export declare const demoCatalog: {
    id: string;
    url: string;
}[];
export declare function compositionDemo(): Promise<{
    waitingForProvider: boolean;
    first: string;
    waitingAfterRemoval: boolean;
    released: boolean;
    second: string;
    probe: import("./services.js").Probe;
    scope: string;
    processIsolation: string;
}>;
