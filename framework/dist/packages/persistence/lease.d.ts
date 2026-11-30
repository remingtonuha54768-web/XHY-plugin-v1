export interface LeaseOwner {
    token: string;
    pid: number;
    ticks: string;
    host: string;
}
export declare function leaseStatus(directory: string): {
    state: 'unlocked';
    owner?: undefined;
} | {
    state: string;
    owner: LeaseOwner;
};
/** A held directory lease is never stolen from a live/unknown process, or reclaimed by age. */
export declare function acquireLease(directory: string, recoverDead?: boolean): {
    owner: LeaseOwner;
    assert(): void;
    release(): void;
};
