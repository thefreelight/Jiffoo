import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError, sendMappedError } from '@/utils/api-errors';
import { sendSuccess } from '@/utils/response';
import { AddressBookPrecondition, AddressBookService, addressInput } from './address-book';

const edit = addressInput.partial().refine(body => Object.keys(body).length > 0);
const param = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 128 } } };
const schema = { tags: ['account'], security: [{ bearerAuth: [] }], params: param };

function expectRevision(request: FastifyRequest, reply: FastifyReply): string | undefined {
  const header = request.headers['if-match'];
  if (header === undefined) {
    reply.code(428).send({ success: false, error: { code: 'PRECONDITION_REQUIRED', message: 'Supply the current address book ETag.' } });
    return;
  }
  const version = typeof header === 'string' ? /^"(0|[1-9]\d{0,18})"$/.exec(header)?.[1] : undefined;
  if (!version) {
    reply.code(412).send({ success: false, error: { code: 'PRECONDITION_FAILED', message: 'The address book revision is invalid.' } });
  }
  return version;
}

export async function addressRoutes(app: FastifyInstance) {
  app.get('/addresses', { schema: { tags: ['account'], security: [{ bearerAuth: [] }] } }, async (request, reply) => {
    try {
      if (request.user!.role !== 'USER') throw new ApiError('FORBIDDEN');
      const book = await AddressBookService.list(request.user!.id);
      return sendSuccess(reply.header('ETag', `"${book.revision}"`).header('Cache-Control', 'private, no-store'), book);
    } catch (error) { return sendMappedError(reply, error); }
  });
  for (const [method, url, type] of [
    ['POST', '/addresses', 'create'],
    ['PATCH', '/addresses/:id', 'update'],
    ['PUT', '/addresses/:id/default', 'default'],
    ['DELETE', '/addresses/:id', 'remove'],
  ] as const) {
    app.route({
      method, url, schema: type === 'create' ? { tags: schema.tags, security: schema.security } : schema,
      async handler(request, reply) {
        try {
          if (request.user!.role !== 'USER') throw new ApiError('FORBIDDEN');
          const revision = expectRevision(request, reply);
          if (revision === undefined) return;
          const id = (request.params as { id?: string } | undefined)?.id ?? '';
          const action = type === 'create' ? { type, data: addressInput.parse(request.body) }
            : type === 'update' ? { type, id, data: edit.parse(request.body) } : { type, id };
          const book = await AddressBookService.write(request.user!.id, revision, action);
          return sendSuccess(reply.header('ETag', `"${book.revision}"`).header('Cache-Control', 'private, no-store'), book, undefined, type === 'create' ? 201 : 200);
        } catch (error) {
          if (error instanceof AddressBookPrecondition) {
            return reply.code(412).send({ success: false, error: { code: 'PRECONDITION_FAILED', message: 'The address book revision changed.' } });
          }
          return sendMappedError(reply, error);
        }
      },
    });
  }
}
