/**
 * The scripts of the plugins switched on for this store, each as one `<script>` on the page.
 *
 * The addresses come from the Core API (see lib/storefront-plugin-scripts): what a plugin's script
 * does is the plugin's own, and the storefront does not read it. An address that is not a path on
 * this origin under a plugin's routes is left out, whatever the answer said.
 */
import { isStorefrontPluginScript } from '@/lib/storefront-plugin-scripts';

export function StorefrontPluginScripts({ scripts }: { scripts: readonly string[] }) {
  const carried = scripts.filter(isStorefrontPluginScript);
  if (carried.length === 0) return null;
  return (
    <>
      {carried.map((src) => (
        <script key={src} src={src} async={true} />
      ))}
    </>
  );
}
