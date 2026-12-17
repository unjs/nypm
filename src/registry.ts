import type { PackageInfo, GetPackageInfoOptions } from "./types.ts";

const NPM_REGISTRY = "https://registry.npmjs.org";

/**
 * Fetches the metadata of a package from the npm registry.
 *
 * @param nameSpec - Package name, optionally with an exact version or a dist-tag (`vue`, `vue@3.5.0`, `vue@beta`). Version ranges are not resolved.
 * @param options - Options to pass to the API call.
 * @param options.registry - The registry URL to query. Defaults to `https://registry.npmjs.org`.
 */
export async function getPackageInfo(
  nameSpec: string,
  options: GetPackageInfoOptions = {},
): Promise<PackageInfo> {
  const registry = options.registry?.replace(/\/$/, "") || NPM_REGISTRY;
  const { name, version } = parsePackageSpec(nameSpec);
  const encodedName = encodePackageName(name);

  const response = await fetch(`${registry}/${encodedName}`);
  if (!response.ok) {
    let status = `error ${response.status}`;
    if (response.status === 404) status = "not found";
    else if (response.status === 403) status = "forbidden";
    throw new Error(`Package ${name}: ${status}`, { cause: response });
  }

  const data = await response.json();
  const distTags: Record<string, string> = data["dist-tags"] || {};
  const allVersions = Object.keys(data.versions || {});

  // Resolve version: use provided version/tag, or default to "latest"
  const versionOrTag = version || "latest";
  const resolvedVersion = distTags[versionOrTag] ?? versionOrTag;

  const versionData = data.versions?.[resolvedVersion];
  if (!versionData) {
    throw new Error(`Version not found: ${name}@${resolvedVersion}`);
  }

  return {
    ...versionData,
    versions: allVersions,
    distTags,
  };
}

function encodePackageName(name: string): string {
  if (name.startsWith("@")) {
    return "@" + encodeURIComponent(name.slice(1));
  }
  return encodeURIComponent(name);
}

function parsePackageSpec(spec: string): { name: string; version?: string } {
  // Handle scoped packages: @scope/pkg@version
  if (spec.startsWith("@")) {
    const slashIndex = spec.indexOf("/");
    if (slashIndex === -1) {
      return { name: spec };
    }
    const afterSlash = spec.slice(slashIndex + 1);
    const atIndex = afterSlash.indexOf("@");
    if (atIndex === -1) {
      return { name: spec };
    }
    return {
      name: spec.slice(0, slashIndex + 1 + atIndex),
      version: afterSlash.slice(atIndex + 1),
    };
  }
  // Non-scoped: pkg@version
  const atIndex = spec.indexOf("@");
  if (atIndex === -1) {
    return { name: spec };
  }
  return { name: spec.slice(0, atIndex), version: spec.slice(atIndex + 1) };
}
