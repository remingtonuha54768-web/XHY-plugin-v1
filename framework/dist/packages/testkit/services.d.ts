export interface Echo {
    echo(text: string): string;
}
export interface Probe {
    timers: number;
    subscriptions: number;
    starts: number;
    stops: number;
    events: number;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        demoEcho: Echo;
        demoConsumer: Echo;
        demoProbe: Probe;
    }
    interface Events {
        'demo/pulse'(): void;
    }
}
export declare const newProbe: () => Probe;
