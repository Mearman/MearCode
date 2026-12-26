import type { SVGProps } from "react";

import { T3_WORDMARK_PATH } from "./t3WordmarkPath";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="292 272 440 480" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M292 752V272H402L512 472L622 272H732V752H632V442L547 597H477L392 442V752H292Z"
        fill="currentColor"
      />
    </svg>
  );
}
