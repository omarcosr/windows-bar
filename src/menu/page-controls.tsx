import { Input as TarveInput, Pressable as TarvePressable, View as TarveView } from "@tarve/core";
import { pageInput } from "./panel";

/**
 * Tarve's controls as the panels' pages draw them, the kit's and the panels' own: what the user does
 * to one reaches its handlers only as its page allows (pageInput), so a press, key or assistive
 * action still on its way to a page just covered or closed acts on nothing. The kit and the panels
 * take these, never Tarve's (scripts/page-gate.test.tsx holds them to it). A `destructive` one (it
 * ends the session, or destroys or asks to) takes no pointer press where the press before it went
 * until the pointer has left that place (pageInput).
 */
export const Pressable = (props: Parameters<typeof TarvePressable>[0] & { destructive?: boolean }) => TarvePressable(pageInput(props));
export const View: typeof TarveView = (props) => TarveView(pageInput(props));
export const Input: typeof TarveInput = (props) => TarveInput(pageInput(props));
