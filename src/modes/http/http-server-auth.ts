// HTTP server — auth manager (tách từ http-server.ts, Iteration 116, phương án
// collaborator). Sở hữu auth token + web ticket store; không giữ state khác.

import http from "http";
import { randomBytes, timingSafeEqual } from "node:crypto";

const STATUS_UNAUTHORIZED = 401;
export const AUTH_TOKEN_BYTES = 32;
/** Ticket one-time cho URL Web UI (F-11): 32 byte ngẫu nhiên, hex. */
const WEB_TICKET_BYTES = 32;
/** Ticket chỉ sống ngắn như vậy và chỉ dùng được MỘT lần. */
const WEB_TICKET_TTL_MS = 60_000;

/**
 * Quản lý auth cho HttpServer: token (Bearer/query), so sánh chống timing
 * attack, và ticket one-time cho Web UI (F-11 — AUDIT.md).
 */
export class HttpAuthManager {
  private readonly token: string;
  /** Ticket one-time → token (F-11): ticket → thời điểm hết hạn (ms epoch). */
  private readonly webTickets = new Map<string, number>();

  constructor(token: string) {
    this.token = token;
  }

  /** Token để nhúng vào URL khi mở Chrome --app (không log). */
  getAccessToken(): string {
    return this.token;
  }

  /**
   * So sánh token chống timing attack — CẤM dùng === trực tiếp với secret
   * (X.md §14: không giả định hệ thống an toàn). So độ dài trước vì
   * timingSafeEqual throw nếu hai buffer khác độ dài.
   */
  safeTokenEqual(provided: string | null | undefined): boolean {
    if (typeof provided !== "string") return false;
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(this.token, "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  /** Kiểm tra auth token từ header Authorization hoặc query param ?token= */
  checkAuth(req: http.IncomingMessage): boolean {
    // Header: Authorization: Bearer <token>
    const authHeader = req.headers["authorization"];
    if (authHeader && typeof authHeader === "string") {
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (match && this.safeTokenEqual(match[1])) return true;
    }

    // Query param: ?token=<token>
    try {
      const url = new URL(req.url || "", `http://${req.headers.host || "localhost"}`);
      if (this.safeTokenEqual(url.searchParams.get("token"))) return true;
    } catch {
      // Bỏ qua lỗi parse URL
    }

    return false;
  }

  /** Gửi phản hồi 401 Unauthorized */
  sendUnauthorized(res: http.ServerResponse): void {
    res.writeHead(STATUS_UNAUTHORIZED, {
      "Content-Type": "application/json",
      "WWW-Authenticate": 'Bearer realm="picro"',
    });
    res.end(JSON.stringify({ error: "Unauthorized: missing or invalid auth token" }));
  }

  /**
   * Ticket one-time cho Web UI (F-11 — AUDIT.md): URL mở Chrome chứa ticket
   * ngắn hạn thay vì token dài hạn; trang web đổi ticket qua
   * POST /api/auth/exchange. Sweep ticket hết hạn mỗi lần tạo (store chỉ lớn
   * bằng số lần khởi động web mode — không unbounded).
   */
  createWebTicket(): string {
    const now = Date.now();
    for (const [ticket, expiresAt] of this.webTickets) {
      if (expiresAt <= now) this.webTickets.delete(ticket);
    }
    const ticket = randomBytes(WEB_TICKET_BYTES).toString("hex");
    this.webTickets.set(ticket, now + WEB_TICKET_TTL_MS);
    return ticket;
  }

  /** True chỉ khi ticket còn hạn CHƯA dùng — consume one-time ngay khi kiểm tra. */
  consumeWebTicket(ticket: unknown): boolean {
    if (typeof ticket !== "string" || ticket.length === 0) return false;
    const expiresAt = this.webTickets.get(ticket);
    if (expiresAt === undefined) return false;
    this.webTickets.delete(ticket);
    return expiresAt > Date.now();
  }
}