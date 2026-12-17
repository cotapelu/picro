// HTTP API Mode entry point
// Port ý tưởng từ pi-mono
// Viết lại bằng TypeScript, không copy code
import { HttpServer } from "./http-server.js";
import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { InteractiveController } from "../interactive/interactive-controller.js";

export interface HttpServerOptions {
  port?: number;
  host?: string;
  runtime: AgentSessionRuntimeInterface;
  controller: InteractiveController;
  authToken?: string;
}

export class HttpServerMode {
  private server: HttpServer | null = null;
  private options: HttpServerOptions;

  constructor(options: HttpServerOptions) {
    this.options = options;
  }

  async start(): Promise<void> {
    this.server = new HttpServer(this.options);
    await this.server.start();
  }

  stop(): void {
    this.server?.stop();
  }
}

export async function startHttpServer(options: HttpServerOptions): Promise<number> {
  const server = new HttpServer(options);
  await server.start();
  // Trả cổng THỰC đã bind (khác yêu cầu khi port 0 = cổng tự do).
  const bound = (server as unknown as { server: { address(): { port?: number } | string | null } }).server.address();
  return typeof bound === "object" && bound && typeof bound.port === "number" ? bound.port : options.port ?? 0;
}
