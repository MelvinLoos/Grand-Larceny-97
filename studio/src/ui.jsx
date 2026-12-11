import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

// --- VIEW STATE THAT IS NOT CAMPAIGN DATA: the map drawer, the scrubbed hour, the "pick on map" request ---
const Ctx = createContext(null);
export const useUi = () => useContext(Ctx);

export function UiProvider({ children }) {
    const [mapOpen, setMapOpen] = useState(false);
    const [hour, setHour] = useState(12);
    const [hourOn, setHourOn] = useState(false); // false = the scrubber is idle and nothing is dimmed
    const [footprint, setFootprint] = useState('mission'); // 'mission' | 'campaign' | 'off'
    const [sim, setSim] = useState({ on: false, flags: {}, completed: [] }); // Simulate Flags: a story state to preview
    const [picking, setPicking] = useState(null); // { want } while a LocationEditor waits for a click
    const cb = useRef(null);

    const requestPick = useCallback((want, onPick) => {
        cb.current = onPick;
        setPicking({ want });
        setMapOpen(true);
    }, []);
    const deliver = useCallback((ref) => {
        cb.current?.(ref);
        cb.current = null;
        setPicking(null);
    }, []);
    const cancelPick = useCallback(() => {
        cb.current = null;
        setPicking(null);
    }, []);

    const value = useMemo(
        () => ({
            mapOpen,
            setMapOpen,
            hour,
            setHour,
            hourOn,
            setHourOn,
            footprint,
            setFootprint,
            sim,
            setSim,
            picking,
            requestPick,
            deliver,
            cancelPick
        }),
        [mapOpen, hour, hourOn, footprint, sim, picking, requestPick, deliver, cancelPick]
    );
    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
