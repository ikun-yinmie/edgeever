import { isCanonicalAndroidApkUrl, type MobileInstallUpdateSource } from "./mobile-release";

type MobileUpdateDestinationDependencies = {
  linking: {
    openURL: (url: string) => Promise<unknown>;
  };
};

export type MobileUpdateDestinationResult = { status: "opened" };

export const openMobileInstallUpdateSource = async (
  source: MobileInstallUpdateSource,
  dependencies: MobileUpdateDestinationDependencies
): Promise<MobileUpdateDestinationResult> => {
  if (source.id !== "github" || !isCanonicalAndroidApkUrl(source.url)) {
    throw new Error("Invalid Android update destination");
  }
  await dependencies.linking.openURL(source.url);
  return { status: "opened" };
};
