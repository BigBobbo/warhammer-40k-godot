/** Absolute path of the Godot data root, with a trailing separator (today the repo's 40k/; Phase 8: the web mirror). */
export declare const GODOT_DATA_ROOT: string;
/** An absolute path under GODOT_DATA_ROOT: godotDataPath('armies', 'orks.json'). */
export declare function godotDataPath(...parts: string[]): string;
