export interface AiProvider {
  complete(system: string, user: string, signal?: AbortSignal): Promise<string>;
  image(prompt: string, signal?: AbortSignal): Promise<Uint8Array>;
  speech(text: string, signal?: AbortSignal): Promise<Uint8Array>;
  vision?(prompt: string, image: Uint8Array, signal?: AbortSignal): Promise<string>;
  analysisIdentity?(): string;
  check?(features: { images: boolean; speech: boolean }): void;
  capabilities?(): { provider: string; planner: boolean; images: boolean; narration: boolean };
}
