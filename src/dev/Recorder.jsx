import React, { useEffect, useState } from 'react';
import { useRecorder } from '../hooks/useRecorder';
import manifest from '../../dev_tools/audio_testing/manifest.json';
import words from '../data/words.json';

// Dev-only dataset recorder: open with ?dev=record (Chrome/Edge — needs the File System Access API).
// Records each manifest word through the app's real capture path (useRecorder → 16 kHz WAV) and
// writes straight into the folder you pick: recordings/<slug>/correct.wav (or off.wav).
// Only words missing correct.wav are queued, so you can stop and resume any time. Near-miss cases
// need no recording: the benchmark grades each word's correct.wav against its manifest.pairs partner.

const SLUGS = Object.keys(manifest.words);
const NATIVE_AUDIO = Object.fromEntries(words.filter((w) => w.audio).map((w) => [w.polish, w.audio]));

// Reference pronunciation: the app's native clip if the word is in the vocabulary, else the
// browser's Polish voice (same fallback as App.playAudio).
function hear(polish) {
    if (NATIVE_AUDIO[polish]) return new Audio(`${import.meta.env.BASE_URL}${NATIVE_AUDIO[polish]}`).play();
    const u = new SpeechSynthesisUtterance(polish);
    u.lang = 'pl-PL';
    window.speechSynthesis.speak(u);
}
const LEGEND = "' = soft sound, tongue raised toward \"ee\" (sh' = ś, ch' = ć, j' = dź) · ny = ń · ih = y as in \"bit\" · ee = i · zh = ż/rz";

async function hasClip(dir, slug, name) {
    try {
        await (await dir.getDirectoryHandle(slug)).getFileHandle(`${name}.wav`);
        return true;
    } catch {
        return false;
    }
}

async function writeClip(dir, slug, name, blob) {
    const folder = await dir.getDirectoryHandle(slug, { create: true });
    const out = await (await folder.getFileHandle(`${name}.wav`, { create: true })).createWritable();
    await out.write(blob);
    await out.close();
}

export const Recorder = () => {
    const rec = useRecorder();
    const [dir, setDir] = useState(null);
    const [queue, setQueue] = useState([]); // slugs still missing correct.wav
    const [clip, setClip] = useState(null); // { blob, url } awaiting save / redo
    const [note, setNote] = useState('');
    const slug = queue[0];

    const pick = async () => {
        try {
            const d = await window.showDirectoryPicker({ id: 'polish-recordings', mode: 'readwrite' });
            if (d.name !== 'recordings') return setNote('Pick the dev_tools/audio_testing/recordings folder.');
            const q = [];
            for (const s of SLUGS) if (!(await hasClip(d, s, 'correct'))) q.push(s);
            setDir(d);
            setQueue(q);
            setNote('');
        } catch (e) {
            if (e.name !== 'AbortError') setNote(String(e.message || e));
        }
    };

    const play = (c = clip) => c && new Audio(c.url).play();
    const discard = () => {
        if (clip) URL.revokeObjectURL(clip.url);
        setClip(null);
    };

    const toggle = async () => {
        if (!slug) return;
        if (!rec.isRecording) {
            discard(); // a new take replaces any unsaved one
            return rec.start();
        }
        const blob = await rec.stop();
        if (!blob || blob.size < 1000) return setNote('Too short — try again.');
        const c = { blob, url: URL.createObjectURL(blob) };
        setClip(c);
        setNote('');
        play(c);
    };

    const save = async (asOff) => {
        if (!clip || !slug) return;
        const name = asOff ? 'off' : 'correct';
        try {
            await writeClip(dir, slug, name, clip.blob);
        } catch (e) {
            return setNote(`Save failed: ${e.message || e}`);
        }
        discard();
        setNote(`Saved ${slug}/${name}.wav`);
        // An "off" take keeps the same word queued so you can go again for a good one.
        if (!asOff) setQueue((q) => q.slice(1));
    };

    const skip = () => {
        discard();
        setQueue((q) => q.slice(1));
    };

    const actions = [
        { key: ' ', label: 'Space · record / stop', run: toggle },
        { key: 'enter', label: 'Enter · save', run: () => save(false) },
        { key: 'o', label: 'O · save as "sounded off"', run: () => save(true) },
        { key: 'r', label: 'R · redo', run: discard },
        { key: 'h', label: 'H · hear it', run: () => slug && hear(manifest.words[slug]) },
        { key: 'p', label: 'P · replay', run: () => play() },
        { key: 's', label: 'S · skip', run: skip },
    ];

    // Re-bound every render so handlers always see current state.
    useEffect(() => {
        if (!dir) return;
        const onKey = (e) => {
            const action = !e.repeat && actions.find((a) => a.key === e.key.toLowerCase());
            if (!action) return;
            e.preventDefault();
            document.activeElement?.blur(); // stop a focused button from also firing on Space/Enter
            action.run();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    return (
        <div style={{ maxWidth: 680, margin: '3rem auto', fontFamily: 'system-ui, sans-serif', color: '#e2e8f0', textAlign: 'center' }}>
            <h1>🎙️ Dataset Recorder</h1>
            {!window.showDirectoryPicker ? (
                <p>Needs Chrome or Edge (File System Access API).</p>
            ) : !dir ? (
                <>
                    <p>Choose <code>dev_tools/audio_testing/recordings</code>. Only missing clips are queued.</p>
                    <button onClick={pick}>Choose folder</button>
                </>
            ) : !slug ? (
                <p>All {SLUGS.length} words recorded ✅</p>
            ) : (
                <>
                    <p style={{ opacity: 0.6 }}>{SLUGS.length - queue.length + 1}/{SLUGS.length} · say it in Polish</p>
                    <div style={{ fontSize: '1.75rem', color: '#38bdf8' }}>{manifest.phonetic?.[slug]}</div>
                    <div style={{ fontSize: '3.5rem', fontWeight: 800 }}>{manifest.words[slug]}</div>
                    <p style={{ opacity: 0.5, fontSize: '0.8rem' }}>{LEGEND}</p>
                    <div style={{ height: 6, background: '#1e293b', borderRadius: 3, margin: '1.5rem 0' }}>
                        <div style={{ height: '100%', width: `${rec.volume * 100}%`, background: '#f87171', borderRadius: 3 }} />
                    </div>
                    <p>{rec.isRecording ? '● Recording…' : clip ? 'Take ready: save, mark off, or redo' : 'Ready'}</p>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                        {actions.map((a) => <button key={a.key} onClick={a.run}>{a.label}</button>)}
                    </div>
                </>
            )}
            {(rec.error || note) && <p style={{ color: '#fbbf24' }}>{rec.error || note}</p>}
        </div>
    );
};
