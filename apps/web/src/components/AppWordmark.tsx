import type { SVGProps } from "react";

import { IS_FORK_PRODUCT } from "@t3tools/shared/productName";
import { T3Wordmark } from "./T3Wordmark";

/** The "E" of the MearCode monogram, as a glyph that takes the surrounding text colour. */
function MearCodeMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="292 272 440 480" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M292 752V272H402L512 472L622 272H732V752H632V442L547 597H477L392 442V752H292Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** The product's glyph: T3's wordmark upstream, MearCode's monogram in a fork build. */
export function AppWordmark(props: SVGProps<SVGSVGElement>) {
  return IS_FORK_PRODUCT ? <MearCodeMark {...props} /> : <T3Wordmark {...props} />;
}
