/** Plain JSON (what crosses a worker boundary and goes into saved reports). */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
