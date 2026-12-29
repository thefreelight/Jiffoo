import { addressFormValues, addressRequest, type Address, type SavedAddress } from './checkout-types';

// View data. The HTTP adapter must map the published DTO and revision headers.
export type AddressEntry = { id: string; version: string; label: string; address: Address };
export type AddressBook = { revision: string; defaultAddressId: string | null; items: AddressEntry[] };
export type AddressMutation =
  | { kind: 'save'; entryId?: string; label: string; address: Address }
  | { kind: 'remove' | 'make-default'; entryId: string };
export type AddressBookPort = {
  read(): Promise<AddressBook>;
  mutate(operation: AddressMutation, revision: string): Promise<{ kind: 'saved'; book: AddressBook } | { kind: 'conflict' }>;
};

export type DeliveryChoice =
  | { kind: 'saved'; id: string; version: string }
  | { kind: 'one-time'; address: Address };

export function defaultDelivery(book: AddressBook): DeliveryChoice | null {
  const entry = book.items.find(item => item.id === book.defaultAddressId);
  return entry ? { kind: 'saved', id: entry.id, version: entry.version } : null;
}

export function deliveryCurrent(book: AddressBook, choice: DeliveryChoice) {
  return choice.kind === 'one-time' || book.items.some(item => item.id === choice.id && item.version === choice.version);
}

type AddressBookDTO = { revision: string; defaultAddressId: string | null; items: Array<SavedAddress & { id: string; version: string; label?: string | null }> };

export function normalizeAddressBook(value: AddressBookDTO): AddressBook {
  return { revision: value.revision, defaultAddressId: value.defaultAddressId, items: value.items.map(entry => ({
    id: entry.id, version: entry.version, label: entry.label || '', address: addressFormValues(entry),
  })) };
}

type SendAddress = (path: string, init?: RequestInit) => Promise<Response>;
export function addressBookPort(send: SendAddress): AddressBookPort {
  async function decode(response: Response) {
    const body = await response.json() as { success: boolean; data?: AddressBookDTO };
    if (!response.ok || !body.success || !body.data || response.headers.get('etag') !== `"${body.data.revision}"`) throw new Error('Invalid address book response');
    return normalizeAddressBook(body.data);
  }
  return {
    async read() { return decode(await send('/bff/account/addresses', { cache: 'no-store' })); },
    async mutate(operation, revision) {
      const entry = operation.entryId ? '/' + encodeURIComponent(operation.entryId) : '';
      const path = '/bff/account/addresses' + entry + (operation.kind === 'make-default' ? '/default' : '');
      const method = operation.kind === 'save' ? (entry ? 'PATCH' : 'POST') : operation.kind === 'remove' ? 'DELETE' : 'PUT';
      const body = operation.kind === 'save' ? JSON.stringify({
        ...addressRequest(operation.address), label: operation.label || null,
        phone: operation.address.phone.trim() || null, addressLine2: operation.address.addressLine2.trim() || null,
        state: operation.address.state.trim() || null, postalCode: operation.address.postalCode.trim() || null,
      }) : undefined;
      const response = await send(path, { method, headers: { 'If-Match': `"${revision}"`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body } : {}), cache: 'no-store' });
      if (response.status === 412) return { kind: 'conflict' };
      return { kind: 'saved', book: await decode(response) };
    },
  };
}
