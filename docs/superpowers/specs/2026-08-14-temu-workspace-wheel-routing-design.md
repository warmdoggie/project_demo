# TEMU Workspace Wheel Routing Design

**Date:** 2026-08-14

## Goal

Keep the TEMU workspace's intentional internal scrolling for long product forms and generated prompts, while allowing users to scroll that content when the pointer is over the fixed result pane.

## Current behavior

The left `.temu-stage-column` is the workspace's vertical scroll container. The right `.temu-suite-results` pane is fixed within the workspace and does not scroll. Wheel input over the right pane therefore targets the outer page instead of the left workspace column, making the left content appear unable to return to its top.

## Interaction design

- Preserve the left column's current height and `overflow: auto` behavior.
- Preserve the right result pane as a fixed, non-scrolling workspace pane.
- Listen for vertical wheel input on the unified workspace.
- Leave wheel input originating inside the left scroll column unchanged.
- When wheel input originates outside the left column, apply its vertical delta to the left column only if that column can move in the requested direction.
- Prevent the outer page from consuming the wheel event only when the left column actually consumes it.
- At the left column's top or bottom boundary, leave the event untouched so normal page scrolling continues.
- Ignore purely horizontal wheel gestures.

This behavior supports mouse wheels and touchpads without adding another visible scrollbar or synchronizing two unequal scroll ranges.

## Scope

The change is limited to the TEMU unified prompt workspace. It does not alter page scrolling, sidebar scrolling, narrow-screen stacked layout, stage navigation, result selection, or any other workspace.

## Verification

An automated UI verification will assert that the workspace installs wheel routing with all of the following properties:

1. Wheel input inside the left column is not rerouted.
2. Wheel input over the right pane moves the left column and prevents outer scrolling when movement is possible.
3. Upward input at the top and downward input at the bottom are not prevented.
4. Horizontal-only gestures are ignored.

Existing prompt-optimization UI verification must continue to pass. Browser verification will confirm the computed left-column scroll range remains internal and the right pane remains fixed.
