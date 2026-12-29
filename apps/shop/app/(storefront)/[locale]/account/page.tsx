import { redirect } from 'next/navigation';
import { AccountManagement } from '@/components/account-management';
import { getStoreContext, messages, requireLocale } from '@/lib/catalog';
import { accountProfile } from '@/lib/server-account';
import { AccountNav } from '@/components/account-nav';
import { CustomerAddresses } from '@/components/customer-addresses';
import { customerData } from '@/lib/server-checkout';
import { normalizeAddressBook } from '@/lib/address-book';
import { localizedCountries } from '@/lib/countries';

export default async function AccountPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await requireLocale((await params).locale);
  const profile = await accountProfile();
  if (!profile) redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/account`)}`);
  const context = await getStoreContext();
  const book = await customerData<Parameters<typeof normalizeAddressBook>[0]>('/account/addresses');
  return <AccountManagement locale={locale} profile={profile} locales={context.supportedLocales} labels={messages(locale).account}
    navigation={<AccountNav locale={locale} active="profile" />}
    addressBook={book ? <CustomerAddresses initial={normalizeAddressBook(book)} locale={locale} countries={localizedCountries(locale)} /> : undefined} />;
}
