// Central place to pin model IDs per provider. Update here when models change —
// nothing else in the app should hard-code a model name.
//
// Tiers:
//   audio - pronunciation transcription / verification (multimodal, critical path)
//   fast  - cheap, low-latency text: coaching bubble, example/comparison sentences
//   smart - background reasoning, fire-and-forget (no latency constraint — quality beats speed):
//           error classification (its label is the source of truth the profile is built on) and
//           the LLM-Wiki learner-profile revision. Both are tiny (~250 tokens), so even the
//           frontier model costs about a cent per call.
//
// audio and smart are pinned; fast uses the "-latest" alias, which Google hot-swaps on each release
// (as of Nov 2026: gemini-flash-lite-latest = 3.5 Flash-Lite).
// audio was chosen with dev_tools/audio_testing/benchmark_audio.py (2026-11-20, 184 clips x 3 runs):
// Hydrogen at low thinking beat the previous 3.8 Flash (medium) on accuracy (84% vs 82%), near-miss
// rejection and consistency, and was faster (p50 3.2s vs 3.6s). Medium thinking was stricter and slower.
// Re-run the benchmark before changing it.
export const MODELS = {
    gemini: {
        audio: 'gemini-4-hydrogen',
        fast: 'gemini-flash-lite-latest',
        smart: 'gemini-4-argon',
    },
    openai: {
        audio: 'gpt-audio-1.5', // successor to the retired gpt-4o-audio-preview line
        fast: 'gpt-4o-mini',
        smart: 'gpt-4o',
    },
};

// Lowest thinking level each Gemini tier's model accepts, used for latency-bound calls (always for
// audio; generateText's thinking: 'minimal'). Gemini 4 and 3.8 Flash reject 'minimal' outright.
export const GEMINI_MIN_THINKING = { audio: 'low', fast: 'minimal', smart: 'low' };

// Default provider; override with VITE_AI_PROVIDER=openai. The dev audio harness can also
// pass a provider per call to A/B them on the same recordings.
export const DEFAULT_PROVIDER = (import.meta.env.VITE_AI_PROVIDER || 'gemini').toLowerCase();
