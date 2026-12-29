import { GuestRecoveryHandoff } from '@/components/guest-recovery-entry';
import { getStoreContext } from '@/lib/catalog';

export default async function GuestRecoveryPage() {
  return <GuestRecoveryHandoff locale={(await getStoreContext()).defaultLocale} />;
}
