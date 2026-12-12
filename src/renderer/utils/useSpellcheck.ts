import { useEffect, useState } from 'react';

const STORAGE_KEY = 'trackdraft.spellcheck';
const CHANGE_EVENT = 'trackdraft:spellcheckChanged';

/** On by default: lyrics are prose too, and the right-click menu (in the main process) offers
 * the suggestions. Stored per-install in localStorage -- it only changes how the text boxes
 * look, so it doesn't belong in the database. */
function read(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSpellcheckEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // storage unavailable -- the toggle just won't persist
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useSpellcheck(): boolean {
  const [enabled, setEnabled] = useState(read);
  useEffect(() => {
    const sync = () => setEnabled(read());
    window.addEventListener(CHANGE_EVENT, sync);
    return () => window.removeEventListener(CHANGE_EVENT, sync);
  }, []);
  return enabled;
}
