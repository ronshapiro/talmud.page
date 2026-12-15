import {Attributes, HtmlVisitor} from "./html_visitor";

export class DataOverlayRemover extends HtmlVisitor {
  private skippingOverlayDepth = 0;

  shouldRun(input: string): boolean {
    return input.includes("data-overlay");
  }

  visitStartTag(tag: string, attributes: Attributes): void {
    if (this.skippingOverlayDepth > 0) {
      this.skippingOverlayDepth += 1;
      return;
    }
    if (tag === "i" && attributes.some(([name]) => name === "data-overlay")) {
      this.skippingOverlayDepth = 1;
      return;
    }
    this.appendStartTag(tag, attributes);
  }

  visitEndTag(tag: string): void {
    if (this.skippingOverlayDepth > 0) {
      this.skippingOverlayDepth -= 1;
      return;
    }
    this.appendEndTag(tag);
  }

  visitText(text: string): void {
    if (this.skippingOverlayDepth === 0) {
      this.appendText(text);
    }
  }
}
