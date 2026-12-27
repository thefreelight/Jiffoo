/**
 * Trace Context - Request tracing context
 * 
 * Generates a unique requestId (X-Request-Id) for each request, persisting throughout the request lifecycle.
 * Supports distributed tracing and log correlation.
 */

import { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify'
import fp from 'fastify-plugin'
import { AsyncLocalStorage } from 'async_hooks'
import { v4 as uuidv4 } from 'uuid'
import { performance } from 'node:perf_hooks'
import { createRouteLatencyRecorder } from '@/infra/route-latency'

export const REQUEST_ID_HEADER = 'X-Request-Id'
export const REQUEST_ID_HEADER_LOWERCASE = 'x-request-id'
export const LEGACY_TRACE_ID_HEADER = 'x-trace-id'

// Trace context storage
const traceStorage = new AsyncLocalStorage<TraceContext>()

/**
 * Trace context interface
 */
export interface TraceContext {
  requestId: string         // Main Request ID (X-Request-Id)
  traceId: string           // Alias for requestId (for legacy compatibility)
  spanId: string            // Current span ID
  parentSpanId?: string     // Parent span ID
  serviceName: string       // Service name
  startTime: number         // Request start time
  monotonicStart?: number
  errorCode?: string
  pluginGateway?: { requestId: string; caller: string; installationId?: string }
  attributes: Record<string, any>  // Custom attributes
}

/**
 * Generate Span ID
 */
export function generateSpanId(): string {
  return Math.random().toString(16).substring(2, 18)
}

/**
 * Get current trace context
 */
export function getTraceContext(): TraceContext | undefined {
  return traceStorage.getStore()
}

/**
 * Get current request ID
 */
export function getRequestId(request?: FastifyRequest): string {
  if (request) {
    return (request as any).requestId || request.id
  }
  return getTraceContext()?.requestId || 'unknown'
}

/**
 * Get current trace_id (legacy alias)
 */
export function getTraceId(): string | undefined {
  return getTraceContext()?.requestId
}

/**
 * Get request ID from headers (for use in workers/jobs)
 */
export function getRequestIdFromHeaders(
  headers: Record<string, string | string[] | undefined>
): string | null {
  const requestId =
    headers[REQUEST_ID_HEADER_LOWERCASE] ||
    headers[REQUEST_ID_HEADER] ||
    headers[LEGACY_TRACE_ID_HEADER]

  return typeof requestId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(requestId) ? requestId : null
}

/**
 * Execute function in trace context
 */
export function withTraceContext<T>(context: TraceContext, fn: () => T): T {
  return traceStorage.run(context, fn)
}

/**
 * Add trace attribute
 */
export function addTraceAttribute(key: string, value: any): void {
  const context = getTraceContext()
  if (context) {
    context.attributes[key] = value
  }
}

/**
 * Create child span
 */
export function createChildSpan(name: string): TraceContext | undefined {
  const parent = getTraceContext()
  if (!parent) return undefined

  return {
    requestId: parent.requestId,
    traceId: parent.requestId,
    spanId: generateSpanId(),
    parentSpanId: parent.spanId,
    serviceName: parent.serviceName,
    startTime: Date.now(),
    attributes: { spanName: name }
  }
}

/**
 * Trace Context Fastify plugin
 */
const traceContextPlugin: FastifyPluginAsync<{
  serviceName?: string
  headerName?: string
  generateIfMissing?: boolean
  routeLatency?: ReturnType<typeof createRouteLatencyRecorder>
}> = async (fastify, options) => {
  const {
    serviceName = 'jiffoo-backend',
    generateIfMissing = true
  } = options
  const [{ logger }, { errorCatalog }] = await Promise.all([import('./logger'), import('@/utils/api-errors')])
  const recorder = options.routeLatency ?? (process.env.NODE_ENV === 'production' ? createRouteLatencyRecorder() : undefined)
  if (recorder && !options.routeLatency) {
    let windowStart = Date.now()
    const flush = () => {
      const windowEnd = Date.now()
      const { boundsMs, rows } = recorder.drain()
      for (const row of rows) logger.info('API route latency window', { event: 'api_route_latency', windowStart, windowEnd, boundsMs, ...row })
      windowStart = windowEnd
    }
    const timer = setInterval(flush, 60_000)
    timer.unref()
    fastify.addHook('onClose', async () => { clearInterval(timer); flush() })
  }

  // Decorate request object
  fastify.decorateRequest('requestId', null)
  fastify.decorateRequest('traceId', null) // Legacy
  fastify.decorateRequest('traceContext', null)

  // Request entry hook - Initialize trace context
  fastify.addHook('onRequest', (request: FastifyRequest, reply: FastifyReply, done) => {
    // Get or generate requestId from request headers
    let requestId = getRequestIdFromHeaders(request.headers)
    let parentSpanId: string | undefined

    // Support W3C Trace Context format (traceparent header)
    const traceparent = request.headers.traceparent
    const parent = typeof traceparent === 'string' && /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/.exec(traceparent)
    if (parent && !/^0+$/.test(parent[1]) && !/^0+$/.test(parent[2])) {
      if (!requestId) requestId = parent[1]
      parentSpanId = parent[2]
    }

    // If no requestId and auto-generation is configured
    if (!requestId && generateIfMissing) {
      requestId = uuidv4()
    }

    // Create trace context
    const context: TraceContext = {
      requestId: requestId || 'unknown',
      traceId: requestId || 'unknown', // Map requestId to traceId for compatibility
      spanId: generateSpanId(),
      parentSpanId,
      serviceName,
      startTime: Date.now(),
      monotonicStart: performance.now(),
      attributes: {
        'http.method': request.method,
        'http.route': request.routeOptions.url
      }
    }

      // Inject into request object
      ; (request as any).requestId = requestId
      ; (request as any).traceId = requestId // Legacy support
      ; (request as any).traceContext = context

    // Set response headers
    reply.header(REQUEST_ID_HEADER, context.requestId)
    reply.header(LEGACY_TRACE_ID_HEADER, context.requestId)

    // Set logger context
    request.log = request.log.child({ requestId })

    withTraceContext(context, done)
  })

  // Capture only a Core catalog code from structured error replies, including
  // errors sent directly by handlers. Never serialize a response for logging.
  fastify.addHook('preSerialization', async (request, reply, payload) => {
    if (reply.statusCode < 400 || !payload || typeof payload !== 'object') return
    const response = payload as { success?: unknown; error?: { code?: unknown } }
    const code = response.success === false ? response.error?.code : undefined
    const context = (request as any).traceContext as TraceContext | undefined
    if (context && typeof code === 'string' && Object.hasOwn(errorCatalog, code)) context.errorCode = code
  })

  // Response completion hook - Record request completion
  fastify.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    const context = (request as any).traceContext as TraceContext
    if (!context) return

    const duration = context.monotonicStart === undefined
      ? Date.now() - context.startTime
      : performance.now() - context.monotonicStart
    const route = request.routeOptions.url
    const statusCode = reply.statusCode
    recorder?.record(request.method, route, statusCode, duration)

    // Add response attributes
    context.attributes['http.status_code'] = reply.statusCode
    context.attributes['http.duration_ms'] = duration

    logger.log(statusCode >= 500 ? 'error' : 'info', 'Access Log', {
      event: 'api_request_completed',
      type: 'access',
      requestId: context.requestId,
      trace_id: context.traceId,
      span_id: context.spanId,
      parent_span_id: context.parentSpanId,
      service: context.serviceName,
      method: request.method,
      route: route ?? '<unmatched>',
      statusCode,
      durationMs: Math.round(duration),
      errorCode: statusCode >= 400 ? context.errorCode : undefined,
      pluginRequestId: context.pluginGateway?.requestId,
      pluginCaller: context.pluginGateway?.caller,
      pluginInstallationId: context.pluginGateway?.installationId,
    })
  })

  // Decorator: Get the requestId of the current request
  fastify.decorate('getRequestId', function (request: FastifyRequest): string | undefined {
    return (request as any).requestId
  })

  // Legacy Decorator: Get the trace_id
  fastify.decorate('getRequestTraceId', function (request: FastifyRequest): string | undefined {
    return (request as any).requestId
  })

  // Decorator: Get the trace context of the current request
  fastify.decorate('getRequestTraceContext', function (request: FastifyRequest): TraceContext | undefined {
    return (request as any).traceContext
  })

  // Decorator: Add trace info to logs
  fastify.decorate('logWithTrace', function (
    request: FastifyRequest,
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, any>
  ): void {
    const context = (request as any).traceContext as TraceContext
    const enrichedMeta = {
      ...meta,
      requestId: context?.requestId,
      trace_id: context?.traceId,
      span_id: context?.spanId,
      service: context?.serviceName
    }

    if (fastify.log && fastify.log[level]) {
      fastify.log[level](enrichedMeta, message)
    }
  })
}

export default fp(traceContextPlugin, {
  name: 'trace-context',
  fastify: '5.x'
})

/**
 * Log utility function - Add requestId to any log
 */
export function enrichLogWithTrace(meta: Record<string, any> = {}): Record<string, any> {
  const context = getTraceContext()
  if (context) {
    return {
      ...meta,
      requestId: context.requestId,
      trace_id: context.traceId,
      span_id: context.spanId,
      service: context.serviceName
    }
  }
  return meta
}
