import { createElement } from "react";
import type { AnchorHTMLAttributes, ReactNode } from "react";

type LinkProps = {
  href: string;
  children?: ReactNode;
} & AnchorHTMLAttributes<HTMLAnchorElement>;

/** Test stand-in for next/link: renders a plain anchor. */
export default function Link({ href, children, ...rest }: LinkProps) {
  return createElement("a", { href, ...rest }, children);
}
