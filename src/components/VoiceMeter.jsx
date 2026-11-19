import React, { useEffect, useRef } from 'react';

// Live voice-input meter: a scrolling strip of level bars, newest on the right, like a voice-memo
// waveform. Polls the recorder's getLevel() in its own animation loop, so it never re-renders React.
// When inactive it freezes on the last take, so your attempt stays visible beside the result.
const BAR_MS = 50; // one bar per 50 ms
const BAR_W = 3;
const GAP = 2;
const VOICE = 0.5; // level (~ -35 dBFS) from which a bar counts as speech and lights up
const MAX_BARS = 600; // 30 s of history; older bars have scrolled off any screen anyway

function draw(canvas, bars, live, accent) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    const step = (BAR_W + GAP) * dpr;
    const slots = Math.floor(w / step);
    // Right-aligned over [...bars, live]: the live (still-filling) bar makes the newest edge react
    // within a frame; slots before the first bar show the idle baseline.
    const total = bars.length + (live == null ? 0 : 1);
    for (let i = 0; i < slots; i++) {
        const idx = total - slots + i;
        const level = idx < 0 ? 0 : idx < bars.length ? bars[idx] : live;
        const bh = Math.max(2 * dpr, level * h);
        ctx.fillStyle = level >= VOICE ? accent : 'rgba(255, 255, 255, 0.18)';
        ctx.beginPath();
        // roundRect is iOS 16+; a throw here would take down the whole app, so fall back to square bars.
        if (ctx.roundRect) ctx.roundRect(i * step, (h - bh) / 2, BAR_W * dpr, bh, (BAR_W * dpr) / 2);
        else ctx.rect(i * step, (h - bh) / 2, BAR_W * dpr, bh);
        ctx.fill();
    }
}

export const VoiceMeter = ({ active, getLevel }) => {
    const canvasRef = useRef(null);
    const barsRef = useRef([]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const accent = getComputedStyle(canvas).getPropertyValue('--primary-accent').trim() || '#38bdf8';
        if (!active) {
            draw(canvas, barsRef.current, null, accent); // idle baseline, or the frozen last take
            return;
        }
        barsRef.current = []; // a new take starts from a flat line
        let raf;
        let peak = 0;
        let last = performance.now();
        const frame = (now) => {
            peak = Math.max(peak, getLevel());
            if (now - last >= BAR_MS) {
                barsRef.current.push(peak);
                if (barsRef.current.length > MAX_BARS) barsRef.current.shift();
                peak = 0;
                last = now;
            }
            draw(canvas, barsRef.current, peak, accent);
            raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(raf);
    }, [active, getLevel]);

    return <canvas ref={canvasRef} className="voice-meter" aria-hidden="true" />;
};
