const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");
const fixture = require("../fixtures/visual-ontology-v0.1.json");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const catalog = getOntologyCatalog();
expect(fixture.platform === "TEMU", "Raw ontology fixture must target TEMU");
expect(fixture.missingValueStates?.join(",") === "not_applicable,not_observable,unknown", "Raw fixture must define missing-value states");
expect(fixture.fields.length === 120, "Raw ontology fixture must contain 120 fields");
expect(fixture.fields.every((field) => ["fieldId", "ordinal", "domainId", "nameZh", "definition", "evidenceType", "dataType", "allowedValues", "applicableCategories", "applicableSlots", "activationTags", "notApplicableTags", "generationMapping", "constraintStrength", "evaluationMethod", "errorSeverity", "version"].every((key) => key in field)), "Raw fixture fields must include required metadata");
expect(catalog.version === "visual-ontology-v0.1", "Ontology version must be stable");
expect(catalog.domains.length === 15, "Ontology must contain 15 domains");
expect(catalog.fields.length === 120, "Ontology must contain 120 fields");
expect(new Set(catalog.fields.map((field) => field.fieldId)).size === 120, "Field ids must be unique");
expect(catalog.fields.every((field, index) => field.ordinal === index + 1), "Field ordinals must be continuous");
expect(catalog.fields.every((field) => field.definition && field.dataType && field.evaluationMethod), "Every field must be operationally defined");
console.log(JSON.stringify({ ok: true, domains: 15, fields: 120 }, null, 2));
