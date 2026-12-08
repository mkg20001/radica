export declare const RELAY_NET: "matrix";
export declare const RELAY_TAG: "[Matrix]";
export declare const BRIDGE_CONTENT_KEY: "org.radica.bridge";
export declare const MAX_NAME: number;
export declare const MAX_TEXT: number;

export interface RelayLine {
  net: "matrix" | "telegram";
  name: string;
  text: string;
}

export interface MatrixEvent {
  type?: string;
  sender?: string;
  event_id?: string;
  content?: Record<string, unknown> | null;
  [k: string]: unknown;
}

export interface MatrixSend {
  txnId: string;
  content: {
    msgtype: "m.text";
    body: string;
    "org.radica.bridge": { room: string; msg_id: string };
  };
}

export declare function cleanName(name: unknown): string;
export declare function cleanText(text: unknown): string;
export declare function stripReplyFallback(body: unknown): string;
export declare function relayText(name: unknown, text: unknown, tag?: "[Matrix]" | "[Telegram]"): string;
export declare function parseRelay(text: unknown): RelayLine | null;
export declare function mxidLocalpart(mxid: unknown): string;
export declare function matrixToRadica(event: MatrixEvent | null | undefined, botMxid?: string, displayName?: string): string | null;
export declare function radicaToMatrix(
  msg: { id: string; sender?: string; text?: string } | null | undefined,
  name: string | null | undefined,
  roomId: string,
): MatrixSend | null;
export declare function skipOutbound(sender: unknown, bridges: Record<string, unknown> | null | undefined): boolean;
