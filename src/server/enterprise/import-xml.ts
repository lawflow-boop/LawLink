import {
  SaxesParser,
  type SaxesAttributeNS,
  type SaxesTagNS,
} from "saxes";

export const XML_NAMESPACES = {
  contentTypes:
    "http://schemas.openxmlformats.org/package/2006/content-types",
  officeRelationships:
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  relationships:
    "http://schemas.openxmlformats.org/package/2006/relationships",
  spreadsheet:
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
} as const;

export const OFFICE_DOCUMENT_RELATIONSHIP_TYPE = `${XML_NAMESPACES.officeRelationships}/officeDocument`;
export const WORKSHEET_RELATIONSHIP_TYPE = `${XML_NAMESPACES.officeRelationships}/worksheet`;

const MAX_XML_ELEMENTS = 20_000;

export class StrictXmlError extends Error {
  constructor() {
    super("XML 不符合安全解析要求");
    this.name = "StrictXmlError";
  }
}

interface XmlElement {
  attributes: Record<string, SaxesAttributeNS>;
  local: string;
  parentIndex: number;
  uri: string;
}

export interface WorkbookSheet {
  name: string;
  relationshipId: string;
  sheetId: string;
}

export interface XmlRelationship {
  id: string;
  target: string | null;
  targetMode: string | null;
  type: string;
}

export interface XmlOverride {
  contentType: string;
  partName: string;
}

function strictXmlError(): StrictXmlError {
  return new StrictXmlError();
}

function collectElements(xml: string): XmlElement[] {
  const parser = new SaxesParser<{ xmlns: true; position: false }>({
    xmlns: true,
    position: false,
  });
  const elements: XmlElement[] = [];
  const openElements: number[] = [];

  const reject = (): never => {
    throw strictXmlError();
  };
  parser.on("doctype", reject);
  parser.on("error", reject);
  parser.on("opentag", (tag: SaxesTagNS) => {
    if (elements.length >= MAX_XML_ELEMENTS) reject();
    const index = elements.length;
    elements.push({
      attributes: tag.attributes,
      local: tag.local,
      parentIndex: openElements.at(-1) ?? -1,
      uri: tag.uri,
    });
    openElements.push(index);
  });
  parser.on("closetag", () => {
    openElements.pop();
  });
  parser.on("cdata", () => undefined);
  parser.on("comment", () => undefined);
  parser.on("processinginstruction", () => undefined);

  try {
    parser.write(xml).close();
  } catch (error) {
    if (error instanceof StrictXmlError) throw error;
    throw strictXmlError();
  }
  return elements;
}

function rootElement(
  elements: readonly XmlElement[],
  uri: string,
  local: string,
): XmlElement {
  const roots = elements.filter((element) => element.parentIndex === -1);
  if (
    roots.length !== 1 ||
    roots[0].uri !== uri ||
    roots[0].local !== local
  ) {
    throw strictXmlError();
  }
  return roots[0];
}

function attribute(
  element: XmlElement,
  uri: string,
  local: string,
): string | null {
  const match = Object.values(element.attributes).find(
    (candidate) => candidate.uri === uri && candidate.local === local,
  );
  return match?.value ?? null;
}

function directChildren(
  elements: readonly XmlElement[],
  parentIndex: number,
): Array<{ element: XmlElement; index: number }> {
  return elements.flatMap((element, index) =>
    element.parentIndex === parentIndex ? [{ element, index }] : [],
  );
}

export function parseWorkbookSheets(xml: string): WorkbookSheet[] {
  const elements = collectElements(xml);
  const root = rootElement(
    elements,
    XML_NAMESPACES.spreadsheet,
    "workbook",
  );
  const rootIndex = elements.indexOf(root);
  const sheetContainers = directChildren(elements, rootIndex).filter(
    ({ element }) =>
      element.uri === XML_NAMESPACES.spreadsheet &&
      element.local === "sheets",
  );
  if (sheetContainers.length !== 1) throw strictXmlError();

  const sheets = directChildren(elements, sheetContainers[0].index)
    .filter(
      ({ element }) =>
        element.uri === XML_NAMESPACES.spreadsheet &&
        element.local === "sheet",
    )
    .map(({ element }) => {
      const name = attribute(element, "", "name");
      const sheetId = attribute(element, "", "sheetId");
      const relationshipId = attribute(
        element,
        XML_NAMESPACES.officeRelationships,
        "id",
      );
      if (!name || !sheetId || !relationshipId) throw strictXmlError();
      return { name, relationshipId, sheetId };
    });
  if (sheets.length === 0) throw strictXmlError();
  return sheets;
}

export function parseRelationships(xml: string): XmlRelationship[] {
  const elements = collectElements(xml);
  const root = rootElement(
    elements,
    XML_NAMESPACES.relationships,
    "Relationships",
  );
  const relationships = directChildren(elements, elements.indexOf(root))
    .filter(
      ({ element }) =>
        element.uri === XML_NAMESPACES.relationships &&
        element.local === "Relationship",
    )
    .map(({ element }) => {
      const id = attribute(element, "", "Id");
      const type = attribute(element, "", "Type");
      if (!id || !type) throw strictXmlError();
      return {
        id,
        target: attribute(element, "", "Target"),
        targetMode: attribute(element, "", "TargetMode"),
        type,
      };
    });
  return relationships;
}

export function parseContentTypeOverrides(xml: string): XmlOverride[] {
  const elements = collectElements(xml);
  const root = rootElement(
    elements,
    XML_NAMESPACES.contentTypes,
    "Types",
  );
  const overrides = directChildren(elements, elements.indexOf(root))
    .filter(
      ({ element }) =>
        element.uri === XML_NAMESPACES.contentTypes &&
        element.local === "Override",
    )
    .map(({ element }) => {
      const partName = attribute(element, "", "PartName");
      const contentType = attribute(element, "", "ContentType");
      if (!partName || !contentType) throw strictXmlError();
      return { contentType, partName };
    });
  return overrides;
}
