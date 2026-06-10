'use strict';
/*
 * geometry.js — pure, electron-free corner math so it can be unit-tested.
 * All inputs are plain {x,y,width,height} rects (work area / display bounds)
 * and {x,y} points. No side effects.
 */

const CORNERS = ['topRight', 'bottomRight', 'bottomLeft', 'topLeft'];

function isRight(c) { return c === 'topRight' || c === 'bottomRight'; }
function isTop(c) { return c === 'topRight' || c === 'topLeft'; }

/** Top-left coords to pin a width×height window into `corner` of work area `wa`, inset by `margin`. */
function cornerPosition(corner, wa, width, height, margin) {
  const x = isRight(corner) ? wa.x + wa.width - width - margin : wa.x + margin;
  const y = isTop(corner) ? wa.y + margin : wa.y + wa.height - height - margin;
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * L-shaped hot zone hugging the two DISPLAY edges that meet at `corner`.
 * `edge` = how close to an edge counts as "on" it; `lip` = how far along that
 * edge from the corner still triggers. Using full display bounds (not work area)
 * means the literal screen corner — where a flung cursor actually stops — is inside
 * the zone, which is the whole point (the old work-area zone missed it under the menu bar).
 */
function inHotCorner(point, bounds, corner, edge, lip) {
  const cornerX = isRight(corner) ? bounds.x + bounds.width : bounds.x;
  const cornerY = isTop(corner) ? bounds.y : bounds.y + bounds.height;
  const dx = Math.abs(point.x - cornerX); // distance from the vertical (side) edge
  const dy = Math.abs(point.y - cornerY); // distance from the horizontal (top/bottom) edge
  return (dx <= edge && dy <= lip) || (dx <= lip && dy <= edge);
}

const CORNER_LABEL = {
  topRight: 'Pravý horní',
  bottomRight: 'Pravý dolní',
  bottomLeft: 'Levý dolní',
  topLeft: 'Levý horní',
};

module.exports = { CORNERS, isRight, isTop, cornerPosition, inHotCorner, CORNER_LABEL };
