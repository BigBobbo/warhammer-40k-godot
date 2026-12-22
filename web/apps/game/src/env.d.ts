/// <reference types="vite/client" />
declare module 'virtual:w40k-releases' {
  const releases: Array<{ version: string; date: string; summary: string; changes: string[] }>;
  export default releases;
}
