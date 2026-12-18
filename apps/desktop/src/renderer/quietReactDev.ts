// Imported first by main.tsx, before React reads these.
//
// React's development build records every element's async stack
// (`console.createTask`) and writes every re-rendered component, with a diff of
// its props, to the Performance panel (`console.timeStamp`), whether or not
// anyone is looking. With a few thousand chats in a prop that was most of the
// pause when a new chat opened under `npm run dev` (#5068). Both are off unless
// asked for: run `localStorage.reactTracks = '1'` in DevTools and reload.
// Production React has neither, so a packaged app is unaffected.
if (import.meta.env.DEV) {
  let wanted = false;
  try { wanted = localStorage.getItem('reactTracks') === '1'; } catch { /* storage is off */ }
  if (!wanted) Object.assign(console, { createTask: undefined, timeStamp: undefined });
}

export {};
