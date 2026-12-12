// @ts-check
/**
 * Deliberately small JSON-Schema subset validator (no dependencies).
 * Supported: type (object|array|string|integer|number|boolean|null), properties, required,
 * additionalProperties (false only), enum, minLength, maxLength, pattern, minimum, maximum,
 * items, minItems, maxItems. Anything else in a schema is rejected at definition time.
 */

const SUPPORTED = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'enum', 'minLength', 'maxLength', 'pattern',
  'minimum', 'maximum', 'items', 'minItems', 'maxItems', 'description', 'default',
]);

/**
 * Throws if the schema uses unsupported keywords (so validation can never silently pass).
 * @param {any} schema
 * @param {string} [at]
 */
export function assertSupportedSchema(schema, at = '$') {
  if (!schema || typeof schema !== 'object') throw new Error(`${at}: schema must be an object`);
  for (const k of Object.keys(schema)) if (!SUPPORTED.has(k)) throw new Error(`${at}: unsupported schema keyword ${k}`);
  if (schema.type === 'object' && schema.additionalProperties !== false) throw new Error(`${at}: objects must set additionalProperties:false`);
  for (const [k, v] of Object.entries(schema.properties ?? {})) assertSupportedSchema(v, `${at}.${k}`);
  if (schema.items) assertSupportedSchema(schema.items, `${at}[]`);
}

/**
 * @param {any} schema
 * @param {unknown} value
 * @param {string} [at]
 * @returns {string[]} errors (empty when valid)
 */
export function validate(schema, value, at = '$') {
  /** @type {string[]} */
  const errors = [];
  const t = schema.type;
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (t === 'integer') {
    if (!Number.isInteger(value)) return [`${at}: expected integer`];
  } else if (t === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [`${at}: expected number`];
  } else if (t && t !== actual) {
    return [`${at}: expected ${t}, got ${actual}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: must be one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${at}: longer than ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: does not match pattern`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${at}[${i}]`)));
  }
  if (actual === 'object') {
    const obj = /** @type {Record<string, unknown>} */ (value);
    for (const r of schema.required ?? []) if (!Object.prototype.hasOwnProperty.call(obj, r)) errors.push(`${at}: missing required ${r}`);
    for (const [k, v] of Object.entries(obj)) {
      const sub = schema.properties?.[k];
      if (!sub) {
        if (schema.additionalProperties === false) errors.push(`${at}: unexpected property ${k}`);
        continue;
      }
      errors.push(...validate(sub, v, `${at}.${k}`));
    }
  }
  return errors;
}
