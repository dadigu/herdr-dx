// Draws nothing: fills layout space (zen mode's side margins).
import { View, div } from "gpui-kit";
export default class Spacer extends View {
  render() { return div().size_full(); }
}
