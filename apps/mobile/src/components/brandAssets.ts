import Constants from "expo-constants";

import { FORK_PRODUCT_NAME } from "../lib/productName";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const T3_CODE_BRAND_MARK_SOURCE =
  FORK_PRODUCT_NAME !== undefined
    ? require("../../../../assets/mearcode/mearcode-web-apple-touch-180.png")
    : appVariant === "development"
      ? require("../../../../assets/dev/blueprint-web-apple-touch-180.png")
      : appVariant === "preview"
        ? require("../../../../assets/nightly/nightly-web-apple-touch-180.png")
        : require("../../../../assets/prod/t3-black-web-apple-touch-180.png");
