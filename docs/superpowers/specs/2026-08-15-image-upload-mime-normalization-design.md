# Image Upload MIME Normalization Design

## Problem

Prompt generation uploads local product and style images through the in-memory image upload path. That path rejects a file before inspecting its bytes when the browser-declared MIME type and filename extension differ. Valid supported images can therefore fail before Prompt analysis starts.

The repository's product-card upload path already treats decoded image content as authoritative and normalizes the stored MIME type and extension. The Prompt upload path should follow the same boundary.

## Behavior

- Continue requiring a supported filename extension: `.jpg`, `.jpeg`, `.png`, `.webp`, or `.gif`.
- Inspect the file bytes and require the detected format to be JPEG, PNG, WebP, or GIF.
- Treat the detected format as authoritative for the returned MIME type and extension.
- Allow a supported filename extension and browser-declared image MIME type to disagree when the bytes identify a supported image.
- Continue rejecting unsupported extensions such as `.txt`, unsupported formats such as HEIC, corrupt images, oversized files, and images above the pixel limit.

## Scope

Change only the shared in-memory image validator used by task-asset and reference-library uploads. Do not change the browser UI, Prompt provider calls, object-storage permissions, deployment configuration, or unrelated upload flows.

## Verification

Add a regression case proving that PNG bytes submitted with a `.jpg` filename and `image/jpeg` declaration are accepted and normalized to PNG. Retain the existing negative cases proving that unsupported extensions and invalid bytes are rejected. Run the focused stored-image upload verifier, then the relevant Prompt upload and Prompt workspace verifiers.

## Production Boundary

This design and its local implementation do not authorize a production release. Any release requires a separate exact-SHA production release approval under the single-ECS deployment procedure.
