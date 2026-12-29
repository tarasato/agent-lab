export function lastCaller(s) {
    let last = null;
    for (const a of Object.values(s.agents))
        if ((a.toolAt || 0) > (last?.toolAt || 0))
            last = a;
    return last;
}
/** "Bash · cargo · 3 s ago · 41 calls" */
export function callText(a, now, T) {
    const s = Math.max(0, Math.floor((now - (a.toolAt || 0)) / 1000)), time = s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} m` : `${Math.floor(s / 3600)} h`;
    return [a.tool, a.tool && a.summary, T.jobs.ago.replace('{}', time), T.calls.count.replace('{}', String(a.toolTotal))].filter(Boolean).join(' · ');
}
