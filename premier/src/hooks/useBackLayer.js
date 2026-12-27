import { useEffect, useRef, useSyncExternalStore } from 'react';

// Anything that opens over the page signs in here while it is up, so Back
// closes the thing on top (a player's numbers) and not what is underneath it
// (the whole match).
let layers = [];
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function useBackLayer(onClose) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const layer = () => close.current?.();
    layers = [...layers, layer];
    emit();
    return () => { layers = layers.filter((l) => l !== layer); emit(); };
  }, []);
}
export const useLayerCount = () => useSyncExternalStore(subscribe, () => layers.length);
export function closeTopLayer() {
  if (!layers.length) return false;
  layers[layers.length - 1]();
  return true;
}
