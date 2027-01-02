// SPDX-License-Identifier: Apache-2.0
// Request Context — F-10 (AUDIT.md): correlation ID E2E.
//
// AsyncLocalStorage requestId theo từng request HTTP: mọi async continuation
// spawn trong runWithRequestContext (kể cả agent run được trigger từ HTTP
// handler) giữ requestId → log trong quá trình xử lý request chia sẻ MỘT id
// (AGENTS.md S12: "X-Request-ID propagated through every service"). Ngoài
// request → undefined (logger fallback randomUUID per line — giữ hành vi cũ).

import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContext {
  requestId: string;
}

const requestContext = new AsyncLocalStorage<RequestContext>();

/** Chạy `fn` trong request context — async continuation giữ requestId. */
export function runWithRequestContext<T>(requestId: string, fn: () => T): T {
  return requestContext.run({ requestId }, fn);
}

/** requestId của request context hiện tại (undefined ngoài request). */
export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}