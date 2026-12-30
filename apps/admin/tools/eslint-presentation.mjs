// Only the two default, theme-controlled radii. Fixed shapes and theme
// expressions remain valid, as do native controls.
const radiusLiteral = /(?:^|[\s:!])(rounded(?:-(?:[trblse]|tl|tr|bl|br|ss|se|es|ee))?)-\[(7|10)px\]!?(?=\s|$)/g;
const titleTypography = new Set(["fontSize", "lineHeight", "letterSpacing", "fontWeight", "fontFamily"]);

const preferRadiusToken = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      useToken: "Use {{replacement}} instead of the fixed {{radius}} radius so the Admin theme controls it.",
    },
  },
  create(context) {
    function check(node, value) {
      if (typeof value !== "string") return;
      for (const [, utility, size] of value.matchAll(radiusLiteral)) {
        context.report({
          node,
          messageId: "useToken",
          data: { replacement: utility + (size === "7" ? "-md" : "-lg"), radius: size + "px" },
        });
      }
    }
    return {
      Literal(node) { check(node, node.value); },
      TemplateElement(node) { check(node, node.value.cooked); },
    };
  },
};

const noInlinePageTitleTypography = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      usePageTitle: "Use the Admin page-title convention instead of overriding {{property}} inline.",
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "h1") return;
        const style = node.attributes.find((attribute) =>
          attribute.type === "JSXAttribute" && attribute.name.name === "style"
        );
        if (style?.value?.type !== "JSXExpressionContainer" || style.value.expression.type !== "ObjectExpression") return;
        for (const property of style.value.expression.properties) {
          if (property.type !== "Property") continue;
          const name = property.key.type === "Identifier" && !property.computed
            ? property.key.name
            : property.key.type === "Literal" ? property.key.value : undefined;
          if (titleTypography.has(name)) {
            context.report({ node: property, messageId: "usePageTitle", data: { property: name } });
          }
        }
      },
    };
  },
};

const adminPresentation = {
  rules: {
    "prefer-radius-token": preferRadiusToken,
    "no-inline-page-title-typography": noInlinePageTitleTypography,
  },
};

export default adminPresentation;
