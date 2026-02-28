import type { Principal } from "@icp-sdk/core/principal";
export interface Some<T> {
    __kind__: "Some";
    value: T;
}
export interface None {
    __kind__: "None";
}
export type Option<T> = Some<T> | None;
export interface Settings {
    boosterLevel: bigint;
    volume: bigint;
    eqBands: Array<bigint>;
    superPowerMode: boolean;
}
export interface backendInterface {
    getBoosterLevel(): Promise<bigint>;
    getEqBands(): Promise<Array<bigint>>;
    getSettings(): Promise<Settings>;
    getSuperPowerMode(): Promise<boolean>;
    getVolume(): Promise<bigint>;
    resetToDefault(): Promise<void>;
    setBoosterLevel(level: bigint): Promise<void>;
    setEqBand(bandIndex: bigint, value: bigint): Promise<void>;
    setEqBands(bands: Array<bigint>): Promise<void>;
    setSettings(newSettings: Settings): Promise<void>;
    setSuperPowerMode(enabled: boolean): Promise<void>;
    setVolume(volume: bigint): Promise<void>;
}
