"""Audio-tier model benchmark: the app's exact pronunciation prompt, every recorded case, many models.

Usage:  python dev_tools/audio_testing/benchmark_audio.py [--runs 3] [--only hydrogen,3.8] [--skip blind] [--workers 8]

Stdlib only. Reads VITE_GOOGLE_API_KEY from the repo .env. The prompt is extracted from
src/services/aiService.js at runtime, so the benchmark can't drift from what the app sends.
Raw per-call results are written to results/<timestamp>.json.

Cases, built from manifest.json + recordings/<slug>/*.wav:
  correct  your attempt                                  -> should be graded CORRECT
  off      an attempt you flagged as sounding wrong      -> should fail (reported apart: your own call)
  wrong    a different Polish word                       -> should fail
  english  the English translation                       -> should fail
  pair     a correct clip graded against its similar-sounding manifest.pairs partner -> should fail
"""
import argparse, base64, json, os, re, statistics, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
REC = os.path.join(HERE, 'recordings')

# (label, model, thinkingLevel or None for the model's default, prompt mode). Edit freely.
#   target: the app's prompt, which shows the model the target word and asks it to judge.
#   blind:  BLIND_PROMPT below; the model never sees the target and the match is done by fold().
# Results 2026-11-20 (184 clips x 3 runs): hydrogen low won and is what the app ships (84% acc, 22% of
# near-misses accepted, p50 3.2s); 3.8-flash medium, the previous default, 82% / 29% / 3.6s. Medium
# thinking was stricter and slower. 3.5-flash-lite (single run) accepted 86% of near-misses.
CONFIGS = [
    ('hydrogen low', 'gemini-4-hydrogen', 'low', 'target'),  # what the app ships
    ('hydrogen medium', 'gemini-4-hydrogen', 'medium', 'target'),
    ('3.8-flash low', 'gemini-3.8-flash', 'low', 'target'),
    ('3.8-flash medium', 'gemini-3.8-flash', 'medium', 'target'),
    ('3.6-flash minimal', 'gemini-3.6-flash', 'minimal', 'target'),
    ('3.5-flash-lite minimal', 'gemini-3.5-flash-lite', 'minimal', 'target'),
    ('argon low', 'gemini-4-argon', 'low', 'target'),  # frontier accuracy reference, not a latency candidate
    ('hydrogen low blind', 'gemini-4-hydrogen', 'low', 'blind'),
]

# Matches aiService.validatePronunciation; thinking tokens count against it.
MAX_TOKENS = 1024

# Experimental prompt (not in the app). Showing the model the target primes it: on 2026-11-20 every
# wrongly-accepted near-miss was "heard" as exactly the target it was given. Blind transcription cut
# near-miss acceptance to ~5% but rejected 35-57% of correct clips (short isolated words are ambiguous
# without context), so it lost. Worth re-running when new models land. A "strict" variant (target shown,
# told to decide what it heard first) changed nothing on Hydrogen and was dropped.
BLIND_PROMPT = """
      Task: Transcribe the audio using strict Polish phonology.

      Output Format: HEARD_PHRASE;CONFIDENCE

      Rules:
      1. HEARD_PHRASE: Write exactly what was said in Polish spelling (e.g., If you hear the sound 'bitch', write 'być'.).
         Do not correct it toward a word you think was intended; if it is not a real word, write it as heard.
      2. CONFIDENCE: 0.0-1.0 score.

      Example Output:
      dziękuję;0.9
      """


def fold(text):
    """Collapse Polish spellings that sound identical, so homophones (kot/kod, może/morze) still match."""
    words = []
    for w in re.sub(r'[^\w\s]', '', text.lower()).split():
        w = w.replace('rz', 'ż').replace('ó', 'u').replace('ch', 'h')
        for voiced, unvoiced in (('dź', 'ć'), ('dż', 'cz'), ('dz', 'c'), ('ż', 'sz'), ('ź', 'ś'), ('z', 's'),
                                 ('b', 'p'), ('d', 't'), ('g', 'k'), ('w', 'f')):  # word-final devoicing
            if w.endswith(voiced):
                w = w[:-len(voiced)] + unvoiced
                break
        words.append(w)
    return ' '.join(words)


EXPECT_CORRECT = {'correct': True, 'off': False, 'wrong': False, 'english': False}


def load_key():
    m = re.search(r'^VITE_GOOGLE_API_KEY=(.*)$', open(os.path.join(ROOT, '.env'), encoding='utf-8').read(), re.M)
    if not m:
        sys.exit('VITE_GOOGLE_API_KEY not found in .env')
    return m.group(1).strip().strip('"\'')


def load_prompt():
    src = open(os.path.join(ROOT, 'src', 'services', 'aiService.js'), encoding='utf-8').read()
    system = re.search(r'TRANSCRIBER_SYSTEM =(.*?);', src, re.S)
    prompt = re.search(r'const prompt = `(.*?)`;', src, re.S)  # first prompt in the file = validatePronunciation's
    if not (system and prompt and '${targetPolishWord}' in prompt.group(1)):
        sys.exit('Could not extract the pronunciation prompt from aiService.js; update load_prompt().')
    return ''.join(re.findall(r"'([^']*)'", system.group(1))), prompt.group(1)


def build_cases():
    manifest = json.load(open(os.path.join(HERE, 'manifest.json'), encoding='utf-8'))
    words = manifest['words']
    clip = lambda slug, name: os.path.join(REC, slug, name + '.wav')
    cases = [{'key': f'{slug}/{name}', 'kind': name, 'path': clip(slug, name), 'target': target, 'expect': expect}
             for slug, target in words.items() for name, expect in EXPECT_CORRECT.items()
             if os.path.exists(clip(slug, name))]
    for pair in manifest.get('pairs', []):
        for x, y in (pair, pair[::-1]):
            if os.path.exists(clip(x, 'correct')):
                cases.append({'key': f'{x}/correct->{y}', 'kind': 'pair', 'path': clip(x, 'correct'),
                              'target': words[y], 'expect': False})
    return cases


def grade(key, system, prompt, model, level, case, blind=False):
    # Mirrors geminiProvider.generateFromAudio (sampling params are ignored by Gemini 4, kept for parity).
    gc = {'maxOutputTokens': MAX_TOKENS, 'temperature': 0.6, 'topP': 1, 'topK': 1}
    if level:
        gc['thinkingConfig'] = {'thinkingLevel': level}
    audio = base64.b64encode(open(case['path'], 'rb').read()).decode()
    body = json.dumps({
        'systemInstruction': {'parts': [{'text': system}]},
        'contents': [{'parts': [{'text': prompt.replace('${targetPolishWord}', case['target'])},
                                {'inlineData': {'mimeType': 'audio/wav', 'data': audio}}]}],
        'generationConfig': gc,
    }).encode()
    url = f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'
    for attempt in range(5):
        req = urllib.request.Request(url, body, {'x-goog-api-key': key, 'Content-Type': 'application/json'})
        t0 = time.perf_counter()
        try:
            d = json.load(urllib.request.urlopen(req, timeout=60))
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 503) and attempt < 4:
                time.sleep(2 ** attempt)
                continue
            return {'error': f'{e.code} {e.read().decode(errors="replace")[:300]}'}
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < 4:
                time.sleep(2 ** attempt)
                continue
            return {'error': str(e)[:300]}
        cand = (d.get('candidates') or [{}])[0]
        text = ''.join(p.get('text', '') for p in cand.get('content', {}).get('parts', []) if not p.get('thought')).strip()
        if blind:
            correct = fold(text.split(';')[0]) == fold(case['target'])
        else:  # same parse as aiService.validatePronunciation
            correct = (text.split(';') + [''])[1].strip().upper() == 'CORRECT'
        return {'ms': round((time.perf_counter() - t0) * 1000), 'text': text, 'correct': correct,
                'truncated': cand.get('finishReason') == 'MAX_TOKENS',
                'thoughts': d.get('usageMetadata', {}).get('thoughtsTokenCount', 0)}


def summarize(label, rows):
    ok = [r for r in rows if 'error' not in r]
    pct = lambda xs: f'{100 * sum(xs) / len(xs):.0f}%' if xs else '-'
    graded = lambda kind, want: pct([r['correct'] == want for r in ok if r['kind'] == kind])
    scored = [r['correct'] == r['expect'] for r in ok if r['kind'] != 'off']
    lat = sorted(r['ms'] for r in ok)
    verdicts = {}
    for r in ok:
        verdicts.setdefault(r['key'], set()).add(r['correct'])
    cols = [label, pct(scored), graded('correct', False), graded('pair', True), graded('wrong', True),
            graded('english', True), graded('off', True), sum(len(v) > 1 for v in verdicts.values()),
            f'{statistics.median(lat):.0f}' if lat else '-', f'{lat[int(0.9 * (len(lat) - 1))]:.0f}' if lat else '-',
            sum(r['truncated'] for r in ok), len(rows) - len(ok)]
    print('{:30} {:>5} {:>8} {:>8} {:>8} {:>8} {:>7} {:>6} {:>6} {:>6} {:>6} {:>4}'.format(*cols), flush=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--runs', type=int, default=3, help='repeats per case (exposes flaky verdicts)')
    ap.add_argument('--only', default='', help='comma-separated: run configs whose label contains any of these')
    ap.add_argument('--skip', default='', help='comma-separated: skip configs whose label contains any of these')
    ap.add_argument('--workers', type=int, default=8)
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding='utf-8')

    key, (system, prompt), cases = load_key(), load_prompt(), build_cases()
    kinds = {k: sum(c['kind'] == k for c in cases) for k in ('correct', 'pair', 'wrong', 'english', 'off')}
    print(f'{len(cases)} cases x {args.runs} runs: ' + ', '.join(f'{n} {k}' for k, n in kinds.items()))
    print('acc excludes "off". rejCor = correct clips rejected; accX = share of X cases wrongly accepted;')
    print('flaky = cases whose verdict changed between runs; p50/p90 in ms; trunc = hit maxOutputTokens.\n')
    print('{:30} {:>5} {:>8} {:>8} {:>8} {:>8} {:>7} {:>6} {:>6} {:>6} {:>6} {:>4}'.format(
        'config', 'acc', 'rejCor', 'accPair', 'accWrong', 'accEng', 'accOff', 'flaky', 'p50', 'p90', 'trunc', 'err'))

    os.makedirs(os.path.join(HERE, 'results'), exist_ok=True)
    out_path = os.path.join(HERE, 'results', time.strftime('%Y%m%d-%H%M%S') + '.json')
    out = {}
    for label, model, level, mode in CONFIGS:
        has = lambda csv: any(t and t in label for t in csv.split(','))
        if (args.only and not has(args.only)) or has(args.skip):
            continue
        p, blind = (BLIND_PROMPT, True) if mode == 'blind' else (prompt, False)
        probe = grade(key, system, p, model, level, cases[0], blind)  # fail fast on a bad model/level/key
        if 'error' in probe:
            print(f'{label:30} skipped: {" ".join(probe["error"].split())[:200]}', flush=True)
            continue
        jobs = [(c, run) for run in range(args.runs) for c in cases]
        with ThreadPoolExecutor(args.workers) as ex:
            results = list(ex.map(lambda j: grade(key, system, p, model, level, j[0], blind), jobs))
        rows = [{**{k: c[k] for k in ('key', 'kind', 'target', 'expect')}, 'run': run, **r}
                for (c, run), r in zip(jobs, results)]
        summarize(label, rows)
        out[label] = {'model': model, 'thinkingLevel': level, 'mode': mode, 'maxOutputTokens': MAX_TOKENS, 'rows': rows}
        with open(out_path, 'w', encoding='utf-8') as f:  # rewritten after each config so Ctrl-C keeps progress
            json.dump(out, f, ensure_ascii=False, indent=1)
    if out:
        print(f'\nRaw results: {out_path}')


if __name__ == '__main__':
    main()
