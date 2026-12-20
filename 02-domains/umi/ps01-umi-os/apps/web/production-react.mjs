// Use React's own functions. There is still one React runtime and one dispatcher.
// The local production shell gets direct ESM bindings for the repeated calls.
import React from 'react';
export default React;
export * from 'react';
export const {
  createContext,createElement,forwardRef,Fragment,memo,useCallback,useContext,useEffect,useId,
  useImperativeHandle,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,
}=React;
