import { requireNativeModule } from "expo";

/** The modifiers held during the latest touch, as client-runtime's PRESS_MODIFIER_BITS. */
export const pressModifiers = (): number =>
  requireNativeModule<{ pressModifiers(): number }>("T3KeyboardCommands").pressModifiers();
