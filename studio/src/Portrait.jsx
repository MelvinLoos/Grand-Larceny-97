import { drawPortrait } from '@game/dialogue/portraits.js';
import { useEffect, useRef } from 'react';

/** The game's own bust renderer (PNG art when it exists, the deterministic procedural bust otherwise). */
export function Portrait({ npc, id, portrait, mood = 'neutral', size = 48 }) {
    const ref = useRef(null);
    useEffect(() => {
        const who = npc ?? { id, portrait, color: '#3a3b3e' };
        drawPortrait(ref.current, { ...who, id: who.id ?? id }, mood);
    }, [npc, id, portrait, mood]);
    return <canvas ref={ref} width={128} height={128} className="portrait" style={{ width: size, height: size }} />;
}
