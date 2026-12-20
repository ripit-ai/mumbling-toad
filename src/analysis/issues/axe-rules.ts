/**
 * The axe-core rules a crawl checks. Generated from axe-core by accessibility.test.ts, so that listing them needn't
 * load axe-core itself. `wcag` is null for a best practice.
 */
export interface AxeRule {
    id: string;
    impact: string;
    help: string;
    description: string;
    wcag: string | null;
    url: string;
}

export const AXE_RULES: readonly AxeRule[] = [
    {
        "id": "accesskeys",
        "impact": "serious",
        "help": "accesskey attribute value should be unique",
        "description": "Ensure every accesskey attribute value is unique",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/accesskeys"
    },
    {
        "id": "area-alt",
        "impact": "critical",
        "help": "Active <area> elements must have alternative text",
        "description": "Ensure <area> elements of image maps have alternative text",
        "wcag": "2.4.4, 4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/area-alt"
    },
    {
        "id": "aria-allowed-attr",
        "impact": "critical",
        "help": "Elements must only use supported ARIA attributes",
        "description": "Ensure an element's role supports its ARIA attributes",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-allowed-attr"
    },
    {
        "id": "aria-allowed-role",
        "impact": "minor",
        "help": "ARIA role should be appropriate for the element",
        "description": "Ensure role attribute has an appropriate value for the element",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-allowed-role"
    },
    {
        "id": "aria-braille-equivalent",
        "impact": "serious",
        "help": "aria-braille attributes must have a non-braille equivalent",
        "description": "Ensure aria-braillelabel and aria-brailleroledescription have a non-braille equivalent",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-braille-equivalent"
    },
    {
        "id": "aria-command-name",
        "impact": "serious",
        "help": "ARIA commands must have an accessible name",
        "description": "Ensure every ARIA button, link and menuitem has an accessible name",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-command-name"
    },
    {
        "id": "aria-conditional-attr",
        "impact": "serious",
        "help": "ARIA attributes must be used as specified for the element's role",
        "description": "Ensure ARIA attributes are used as described in the specification of the element's role",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-conditional-attr"
    },
    {
        "id": "aria-deprecated-role",
        "impact": "minor",
        "help": "Deprecated ARIA roles must not be used",
        "description": "Ensure elements do not use deprecated roles",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-deprecated-role"
    },
    {
        "id": "aria-dialog-name",
        "impact": "serious",
        "help": "ARIA dialog and alertdialog nodes should have an accessible name",
        "description": "Ensure every ARIA dialog and alertdialog node has an accessible name",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-dialog-name"
    },
    {
        "id": "aria-hidden-body",
        "impact": "critical",
        "help": "aria-hidden=\"true\" must not be present on the document body",
        "description": "Ensure aria-hidden=\"true\" is not present on the document body.",
        "wcag": "1.3.1, 4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-hidden-body"
    },
    {
        "id": "aria-hidden-focus",
        "impact": "serious",
        "help": "ARIA hidden element must not be focusable or contain focusable elements",
        "description": "Ensure aria-hidden elements are not focusable nor contain focusable elements",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-hidden-focus"
    },
    {
        "id": "aria-input-field-name",
        "impact": "serious",
        "help": "ARIA input fields must have an accessible name",
        "description": "Ensure every ARIA input field has an accessible name",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-input-field-name"
    },
    {
        "id": "aria-meter-name",
        "impact": "serious",
        "help": "ARIA meter nodes must have an accessible name",
        "description": "Ensure every ARIA meter node has an accessible name",
        "wcag": "1.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-meter-name"
    },
    {
        "id": "aria-progressbar-name",
        "impact": "serious",
        "help": "ARIA progressbar nodes must have an accessible name",
        "description": "Ensure every ARIA progressbar node has an accessible name",
        "wcag": "1.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-progressbar-name"
    },
    {
        "id": "aria-prohibited-attr",
        "impact": "serious",
        "help": "Elements must only use permitted ARIA attributes",
        "description": "Ensure ARIA attributes are not prohibited for an element's role",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-prohibited-attr"
    },
    {
        "id": "aria-required-attr",
        "impact": "critical",
        "help": "Required ARIA attributes must be provided",
        "description": "Ensure elements with ARIA roles have all required ARIA attributes",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-required-attr"
    },
    {
        "id": "aria-required-children",
        "impact": "critical",
        "help": "Certain ARIA roles must contain particular children",
        "description": "Ensure elements with an ARIA role that require child roles contain them",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-required-children"
    },
    {
        "id": "aria-required-parent",
        "impact": "critical",
        "help": "Certain ARIA roles must be contained by particular parents",
        "description": "Ensure elements with an ARIA role that require parent roles are contained by them",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-required-parent"
    },
    {
        "id": "aria-roles",
        "impact": "critical",
        "help": "ARIA roles used must conform to valid values",
        "description": "Ensure all elements with a role attribute use a valid value",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-roles"
    },
    {
        "id": "aria-tab-name",
        "impact": "serious",
        "help": "ARIA tab nodes must have an accessible name",
        "description": "Ensure every ARIA tab node has an accessible name",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-tab-name"
    },
    {
        "id": "aria-text",
        "impact": "serious",
        "help": "\"role=text\" should have no focusable descendants",
        "description": "Ensure role=\"text\" is used on elements with no focusable descendants",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-text"
    },
    {
        "id": "aria-toggle-field-name",
        "impact": "serious",
        "help": "ARIA toggle fields must have an accessible name",
        "description": "Ensure every ARIA toggle field has an accessible name",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-toggle-field-name"
    },
    {
        "id": "aria-tooltip-name",
        "impact": "serious",
        "help": "ARIA tooltip nodes must have an accessible name",
        "description": "Ensure every ARIA tooltip node has an accessible name",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-tooltip-name"
    },
    {
        "id": "aria-treeitem-name",
        "impact": "serious",
        "help": "ARIA treeitem nodes should have an accessible name",
        "description": "Ensure every ARIA treeitem node has an accessible name",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-treeitem-name"
    },
    {
        "id": "aria-valid-attr-value",
        "impact": "critical",
        "help": "ARIA attributes must conform to valid values",
        "description": "Ensure all ARIA attributes have valid values",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-valid-attr-value"
    },
    {
        "id": "aria-valid-attr",
        "impact": "critical",
        "help": "ARIA attributes must conform to valid names",
        "description": "Ensure attributes that begin with aria- are valid ARIA attributes",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/aria-valid-attr"
    },
    {
        "id": "autocomplete-valid",
        "impact": "serious",
        "help": "autocomplete attribute must be used correctly",
        "description": "Ensure the autocomplete attribute is correct and suitable for the form field",
        "wcag": "1.3.5 (AA)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/autocomplete-valid"
    },
    {
        "id": "avoid-inline-spacing",
        "impact": "serious",
        "help": "Inline text spacing must be adjustable with custom stylesheets",
        "description": "Ensure that text spacing set through style attributes can be adjusted with custom stylesheets",
        "wcag": "1.4.12 (AA)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/avoid-inline-spacing"
    },
    {
        "id": "blink",
        "impact": "serious",
        "help": "<blink> elements are deprecated and must not be used",
        "description": "Ensure <blink> elements are not used",
        "wcag": "2.2.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/blink"
    },
    {
        "id": "button-name",
        "impact": "critical",
        "help": "Buttons must have discernible text",
        "description": "Ensure buttons have discernible text",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/button-name"
    },
    {
        "id": "bypass",
        "impact": "serious",
        "help": "Page must have means to bypass repeated blocks",
        "description": "Ensure each page has at least one mechanism for a user to bypass navigation and jump straight to the content",
        "wcag": "2.4.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/bypass"
    },
    {
        "id": "color-contrast",
        "impact": "serious",
        "help": "Elements must meet minimum color contrast ratio thresholds",
        "description": "Ensure the contrast between foreground and background colors meets WCAG 2 AA minimum contrast ratio thresholds",
        "wcag": "1.4.3 (AA)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/color-contrast"
    },
    {
        "id": "definition-list",
        "impact": "serious",
        "help": "<dl> elements must only directly contain properly-ordered <dt> and <dd> groups, <script>, <template> or <div> elements",
        "description": "Ensure <dl> elements are structured correctly",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/definition-list"
    },
    {
        "id": "dlitem",
        "impact": "serious",
        "help": "<dt> and <dd> elements must be contained by a <dl>",
        "description": "Ensure <dt> and <dd> elements are contained by a <dl>",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/dlitem"
    },
    {
        "id": "duplicate-id-aria",
        "impact": "critical",
        "help": "IDs used in ARIA and labels must be unique",
        "description": "Ensure every id attribute value used in ARIA and in labels is unique",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/duplicate-id-aria"
    },
    {
        "id": "empty-heading",
        "impact": "minor",
        "help": "Headings should not be empty",
        "description": "Ensure headings have discernible text",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/empty-heading"
    },
    {
        "id": "empty-table-header",
        "impact": "minor",
        "help": "Table header text should not be empty",
        "description": "Ensure table headers have discernible text",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/empty-table-header"
    },
    {
        "id": "form-field-multiple-labels",
        "impact": "moderate",
        "help": "Form field must not have multiple label elements",
        "description": "Ensure form field does not have multiple label elements",
        "wcag": "3.3.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/form-field-multiple-labels"
    },
    {
        "id": "frame-focusable-content",
        "impact": "serious",
        "help": "Frames with focusable content must not have tabindex=-1",
        "description": "Ensure <frame> and <iframe> elements with focusable content do not have tabindex=-1",
        "wcag": "2.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/frame-focusable-content"
    },
    {
        "id": "frame-title-unique",
        "impact": "serious",
        "help": "Frames must have a unique title attribute",
        "description": "Ensure <iframe> and <frame> elements contain a unique title attribute",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/frame-title-unique"
    },
    {
        "id": "frame-title",
        "impact": "serious",
        "help": "Frames must have an accessible name",
        "description": "Ensure <iframe> and <frame> elements have an accessible name",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/frame-title"
    },
    {
        "id": "heading-order",
        "impact": "moderate",
        "help": "Heading levels should only increase by one",
        "description": "Ensure the order of headings is semantically correct",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/heading-order"
    },
    {
        "id": "html-has-lang",
        "impact": "serious",
        "help": "<html> element must have a lang attribute",
        "description": "Ensure every HTML document has a lang attribute",
        "wcag": "3.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/html-has-lang"
    },
    {
        "id": "html-lang-valid",
        "impact": "serious",
        "help": "<html> element must have a valid value for the lang attribute",
        "description": "Ensure the lang attribute of the <html> element has a valid value",
        "wcag": "3.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/html-lang-valid"
    },
    {
        "id": "html-xml-lang-mismatch",
        "impact": "moderate",
        "help": "HTML elements with lang and xml:lang must have the same base language",
        "description": "Ensure that HTML elements with both valid lang and xml:lang attributes agree on the base language of the page",
        "wcag": "3.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/html-xml-lang-mismatch"
    },
    {
        "id": "image-alt",
        "impact": "critical",
        "help": "Images must have alternative text",
        "description": "Ensure <img> elements have alternative text or a role of none or presentation",
        "wcag": "1.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/image-alt"
    },
    {
        "id": "image-redundant-alt",
        "impact": "minor",
        "help": "Alternative text of images should not be repeated as text",
        "description": "Ensure image alternative is not repeated as text",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/image-redundant-alt"
    },
    {
        "id": "input-button-name",
        "impact": "critical",
        "help": "Input buttons must have discernible text",
        "description": "Ensure input buttons have discernible text",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/input-button-name"
    },
    {
        "id": "input-image-alt",
        "impact": "critical",
        "help": "Image buttons must have alternative text",
        "description": "Ensure <input type=\"image\"> elements have alternative text",
        "wcag": "1.1.1, 4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/input-image-alt"
    },
    {
        "id": "label-content-name-mismatch",
        "impact": "serious",
        "help": "Elements must have their visible text as part of their accessible name",
        "description": "Ensure that elements labelled through their content must have their visible text as part of their accessible name",
        "wcag": "2.5.3 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/label-content-name-mismatch"
    },
    {
        "id": "label-title-only",
        "impact": "serious",
        "help": "Form elements should have a visible label",
        "description": "Ensure that every form element has a visible label and is not solely labeled using hidden labels, or the title or aria-describedby attributes",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/label-title-only"
    },
    {
        "id": "label",
        "impact": "critical",
        "help": "Form elements must have labels",
        "description": "Ensure every form element has a label",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/label"
    },
    {
        "id": "landmark-banner-is-top-level",
        "impact": "moderate",
        "help": "Banner landmark should not be contained in another landmark",
        "description": "Ensure the banner landmark is at top level",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-banner-is-top-level"
    },
    {
        "id": "landmark-contentinfo-is-top-level",
        "impact": "moderate",
        "help": "Contentinfo landmark should not be contained in another landmark",
        "description": "Ensure the contentinfo landmark is at top level",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-contentinfo-is-top-level"
    },
    {
        "id": "landmark-main-is-top-level",
        "impact": "moderate",
        "help": "Main landmark should not be contained in another landmark",
        "description": "Ensure the main landmark is at top level",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-main-is-top-level"
    },
    {
        "id": "landmark-no-duplicate-banner",
        "impact": "moderate",
        "help": "Document should not have more than one banner landmark",
        "description": "Ensure the document has at most one banner landmark",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-no-duplicate-banner"
    },
    {
        "id": "landmark-no-duplicate-contentinfo",
        "impact": "moderate",
        "help": "Document should not have more than one contentinfo landmark",
        "description": "Ensure the document has at most one contentinfo landmark",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-no-duplicate-contentinfo"
    },
    {
        "id": "landmark-no-duplicate-main",
        "impact": "moderate",
        "help": "Document should not have more than one main landmark",
        "description": "Ensure the document has at most one main landmark",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-no-duplicate-main"
    },
    {
        "id": "landmark-one-main",
        "impact": "moderate",
        "help": "Document should have one main landmark",
        "description": "Ensure the document has a main landmark",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-one-main"
    },
    {
        "id": "landmark-unique",
        "impact": "moderate",
        "help": "Landmarks should have a unique role or role/label/title (i.e. accessible name) combination",
        "description": "Ensure landmarks are unique",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/landmark-unique"
    },
    {
        "id": "link-in-text-block",
        "impact": "serious",
        "help": "Links must be distinguishable without relying on color",
        "description": "Ensure links are distinguished from surrounding text in a way that does not rely on color",
        "wcag": "1.4.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/link-in-text-block"
    },
    {
        "id": "link-name",
        "impact": "serious",
        "help": "Links must have discernible text",
        "description": "Ensure links have discernible text",
        "wcag": "2.4.4, 4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/link-name"
    },
    {
        "id": "list",
        "impact": "serious",
        "help": "<ul> and <ol> must only directly contain <li>, <script> or <template> elements",
        "description": "Ensure that lists are structured correctly",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/list"
    },
    {
        "id": "listitem",
        "impact": "serious",
        "help": "<li> elements must be contained in a <ul> or <ol>",
        "description": "Ensure <li> elements are used semantically",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/listitem"
    },
    {
        "id": "marquee",
        "impact": "serious",
        "help": "<marquee> elements are deprecated and must not be used",
        "description": "Ensure <marquee> elements are not used",
        "wcag": "2.2.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/marquee"
    },
    {
        "id": "meta-refresh",
        "impact": "critical",
        "help": "Delayed refresh under 20 hours must not be used",
        "description": "Ensure <meta http-equiv=\"refresh\"> is not used for delayed refresh",
        "wcag": "2.2.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/meta-refresh"
    },
    {
        "id": "meta-viewport-large",
        "impact": "minor",
        "help": "Users should be able to zoom and scale the text up to 500%",
        "description": "Ensure <meta name=\"viewport\"> can scale a significant amount",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/meta-viewport-large"
    },
    {
        "id": "meta-viewport",
        "impact": "moderate",
        "help": "Zooming and scaling must not be disabled",
        "description": "Ensure <meta name=\"viewport\"> does not disable text scaling and zooming",
        "wcag": "1.4.4 (AA)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/meta-viewport"
    },
    {
        "id": "nested-interactive",
        "impact": "serious",
        "help": "Interactive controls must not be nested",
        "description": "Ensure interactive controls are not nested as they are not always announced by screen readers or can cause focus problems for assistive technologies",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/nested-interactive"
    },
    {
        "id": "no-autoplay-audio",
        "impact": "moderate",
        "help": "<video> or <audio> elements must not play automatically",
        "description": "Ensure <video> or <audio> elements do not autoplay audio for more than 3 seconds without a control mechanism to stop or mute the audio",
        "wcag": "1.4.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/no-autoplay-audio"
    },
    {
        "id": "object-alt",
        "impact": "serious",
        "help": "<object> elements must have alternative text",
        "description": "Ensure <object> elements have alternative text",
        "wcag": "1.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/object-alt"
    },
    {
        "id": "presentation-role-conflict",
        "impact": "minor",
        "help": "Elements marked as presentational should be consistently ignored",
        "description": "Ensure elements marked as presentational do not have global ARIA or tabindex so that all screen readers ignore them",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/presentation-role-conflict"
    },
    {
        "id": "region",
        "impact": "moderate",
        "help": "All page content should be contained by landmarks",
        "description": "Ensure all page content is contained by landmarks",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/region"
    },
    {
        "id": "role-img-alt",
        "impact": "serious",
        "help": "[role=\"img\"] and [role=\"image\"] elements must have alternative text",
        "description": "Ensure [role=\"img\"] and [role=\"image\"] elements have alternative text",
        "wcag": "1.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/role-img-alt"
    },
    {
        "id": "scope-attr-valid",
        "impact": "moderate",
        "help": "scope attribute should be used correctly",
        "description": "Ensure the scope attribute is used correctly on tables",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/scope-attr-valid"
    },
    {
        "id": "scrollable-region-focusable",
        "impact": "serious",
        "help": "Scrollable region must have keyboard access",
        "description": "Ensure elements that have scrollable content are accessible by keyboard in Safari",
        "wcag": "2.1.1, 2.1.3 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/scrollable-region-focusable"
    },
    {
        "id": "select-name",
        "impact": "critical",
        "help": "Select element must have an accessible name",
        "description": "Ensure select element has an accessible name",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/select-name"
    },
    {
        "id": "server-side-image-map",
        "impact": "minor",
        "help": "Server-side image maps must not be used",
        "description": "Ensure that server-side image maps are not used",
        "wcag": "2.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/server-side-image-map"
    },
    {
        "id": "skip-link",
        "impact": "moderate",
        "help": "The skip-link target should exist and be focusable",
        "description": "Ensure all skip links have a focusable target",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/skip-link"
    },
    {
        "id": "summary-name",
        "impact": "serious",
        "help": "Summary elements must have discernible text",
        "description": "Ensure summary elements have discernible text",
        "wcag": "4.1.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/summary-name"
    },
    {
        "id": "svg-img-alt",
        "impact": "serious",
        "help": "<svg> elements with an img or image role must have alternative text",
        "description": "Ensure <svg> elements with an img, image, graphics-document or graphics-symbol role have accessible text",
        "wcag": "1.1.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/svg-img-alt"
    },
    {
        "id": "tabindex",
        "impact": "serious",
        "help": "Elements should not have tabindex greater than zero",
        "description": "Ensure tabindex attribute values are not greater than 0",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/tabindex"
    },
    {
        "id": "table-duplicate-name",
        "impact": "minor",
        "help": "Tables should not have the same summary and caption",
        "description": "Ensure the <caption> element does not contain the same text as the summary attribute",
        "wcag": null,
        "url": "https://dequeuniversity.com/rules/axe/4.14/table-duplicate-name"
    },
    {
        "id": "target-size",
        "impact": "serious",
        "help": "All touch targets must be 24px large, or leave sufficient space",
        "description": "Ensure touch targets have sufficient size and space",
        "wcag": "2.5.8 (AA)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/target-size"
    },
    {
        "id": "td-headers-attr",
        "impact": "serious",
        "help": "Table cell headers attributes must refer to other <th> elements in the same table",
        "description": "Ensure that each cell in a table that uses the headers attribute refers only to other <th> elements in that table",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/td-headers-attr"
    },
    {
        "id": "th-has-data-cells",
        "impact": "serious",
        "help": "Table headers in a data table must refer to data cells",
        "description": "Ensure that <th> elements and elements with role=columnheader/rowheader have data cells they describe",
        "wcag": "1.3.1 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/th-has-data-cells"
    },
    {
        "id": "valid-lang",
        "impact": "serious",
        "help": "lang attribute must have a valid value",
        "description": "Ensure lang attributes have valid values",
        "wcag": "3.1.2 (AA)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/valid-lang"
    },
    {
        "id": "video-caption",
        "impact": "critical",
        "help": "<video> elements must have captions",
        "description": "Ensure <video> elements have captions",
        "wcag": "1.2.2 (A)",
        "url": "https://dequeuniversity.com/rules/axe/4.14/video-caption"
    }
];
