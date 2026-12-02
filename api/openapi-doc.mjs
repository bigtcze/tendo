// Small helpers shared by the contract checkers that walk api/openapi.yaml.

export const httpMethods = ['get', 'put', 'post', 'patch', 'delete', 'head', 'options', 'trace']

// resolve follows local `#/...` references (with JSON Pointer `~1`/`~0`
// escapes) until it reaches a non-reference node. A reference cycle returns
// undefined instead of looping.
export function resolve(doc, node) {
  const seen = new Set()
  while (node?.$ref) {
    if (seen.has(node.$ref)) return undefined
    seen.add(node.$ref)
    node = node.$ref
      .slice(2)
      .split('/')
      .reduce((value, key) => value?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], doc)
  }
  return node
}

// operationParameters merges path-level and operation-level parameters; an
// operation-level one overrides the path-level one with the same location and
// name. Header names are case-insensitive.
export function operationParameters(doc, pathItem, operation) {
  const out = new Map()
  for (const raw of [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])]) {
    const parameter = resolve(doc, raw)
    const name = parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name
    out.set(`${parameter.in} ${name}`, parameter)
  }
  return out
}
