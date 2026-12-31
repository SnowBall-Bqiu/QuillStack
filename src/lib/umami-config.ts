import { umamiOptions } from './umami-options.mjs';

export {
  cloudScript,
  matchesDomain,
  umamiDomains,
  umamiOptions,
  umamiUrl,
  validUmamiTag,
  websiteIdPattern,
} from './umami-options.mjs';

export type UmamiOptions = NonNullable<ReturnType<typeof umamiOptions>>;
