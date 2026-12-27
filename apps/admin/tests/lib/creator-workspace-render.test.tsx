import React from 'react';
import { it, expect, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CreatorWorkspace } from '@/components/plugins/CreatorWorkspace';
vi.mock('@/lib/store', () => ({ useAuthStore: () => 'staff' }));
vi.mock('@/lib/api', () => ({ apiClient: {}, unwrapApiResponse: vi.fn() }));
it('renders only the current operator’s eligible tasks and escapes the contact source', () => {
  const client = new QueryClient();
  const person = {
    id: '1',
    owner_id: 'staff',
    handle: 'Demo',
    topic: '<img src=x>',
    platform: 'Video',
    contact: 'demo@example.test',
    stage: 0,
    history: '[]',
    channel: 'email',
  };
  client.setQueryData(['creator-crm', 'staff', ''], {
    actor: 'staff',
    plan: 'p',
    plans: [{ id: 'p', name: 'Campaign', total: 3, verified: 0, target: 5 }],
    items: [
      person,
      { ...person, id: '2', handle: 'blocked', stopped: 1 },
      { ...person, id: '3', handle: 'elsewhere', owner_id: 'another' },
    ],
  });
  const html = renderToString(
    <QueryClientProvider client={client}>
      <CreatorWorkspace />
    </QueryClientProvider>,
  );
  expect(html).toContain('demo@example.test');
  expect(html).toContain('&lt;img');
  expect(html).not.toContain('blocked');
  expect(html).not.toContain('elsewhere');
  client.clear();
});
