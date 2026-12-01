(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SecurityToolsCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function evaluatePasswordStrength(password) {
    const pass = String(password || '');
    if (!pass.length) {
      return { score: 0, label: '', widthPct: 0, color: 'transparent' };
    }
    let score = 0;
    if (pass.length >= 6) score++;
    if (pass.length >= 10) score++;
    if (/[A-Z]/.test(pass) && /[a-z]/.test(pass)) score++;
    if (/[0-9]/.test(pass)) score++;
    if (/[^A-Za-z0-9]/.test(pass)) score++;

    const levels = [
      { score: 1, label: 'Very Weak', widthPct: 20, color: '#dc2626' },
      { score: 2, label: 'Weak', widthPct: 40, color: '#ea580c' },
      { score: 3, label: 'Fair', widthPct: 60, color: '#d97706' },
      { score: 4, label: 'Strong', widthPct: 80, color: '#16a34a' },
      { score: 5, label: 'Very Strong', widthPct: 100, color: '#059669' }
    ];
    return levels[Math.max(0, Math.min(score - 1, levels.length - 1))];
  }

  function computeSignaturePdfPlacement(rect, cropBox, rotationDeg) {
    const [left, top, rw, rh] = rect;
    const angle = (((Number(rotationDeg) || 0) % 360) + 360) % 360;
    const dw = angle % 180 ? cropBox.height : cropBox.width;
    const dh = angle % 180 ? cropBox.width : cropBox.height;
    const vx = left * dw;
    const vy = (1 - top - rh) * dh;
    let x;
    let y;
    if (angle === 90) {
      x = cropBox.x + cropBox.width - vy;
      y = cropBox.y + vx;
    } else if (angle === 180) {
      x = cropBox.x + cropBox.width - vx;
      y = cropBox.y + cropBox.height - vy;
    } else if (angle === 270) {
      x = cropBox.x + vy;
      y = cropBox.y + cropBox.height - vx;
    } else {
      x = cropBox.x + vx;
      y = cropBox.y + vy;
    }
    return {
      x,
      y,
      width: rw * dw,
      height: rh * dh,
      rotateDeg: angle
    };
  }

  function parseCustomKeywords(rawInput) {
    return String(rawInput || '')
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
  }

  function findCustomRedactRegions(lines, keywords) {
    const cleanKeywords = Array.isArray(keywords)
      ? keywords.map((k) => String(k || '').trim().toLowerCase()).filter((k) => k.length >= 2)
      : parseCustomKeywords(keywords).map((k) => k.toLowerCase());

    if (!cleanKeywords.length || !Array.isArray(lines)) {
      return { regions: [], matchCount: 0 };
    }

    const regions = [];
    let matchCount = 0;

    lines.forEach((line) => {
      const sorted = [...(line.items || [])].sort((a, b) => a.x - b.x);
      if (!sorted.length) return;
      const lineText = sorted.map((entry) => entry.text || '').join(' ');
      const lowerLine = lineText.toLowerCase();

      let matchedOnLine = 0;
      cleanKeywords.forEach((kw) => {
        let idx = lowerLine.indexOf(kw);
        while (idx !== -1) {
          matchedOnLine++;
          idx = lowerLine.indexOf(kw, idx + kw.length);
        }
      });

      if (matchedOnLine > 0) {
        matchCount += matchedOnLine;
        // Prefer tight per-item bounding boxes when a single item matches,
        // otherwise cover the matched line items cleanly so multi-word phrases never leak.
        const matchingItems = sorted.filter((entry) => {
          const itemLower = String(entry.text || '').toLowerCase();
          return cleanKeywords.some((kw) => itemLower.includes(kw));
        });
        const targets = matchingItems.length > 0 ? matchingItems : sorted;
        targets.forEach((entry) => {
          if (entry.bounds) regions.push(entry.bounds);
        });
      }
    });

    return { regions, matchCount };
  }

  function shouldRunOcrFallback(extractedText, forceOcr) {
    if (forceOcr) return true;
    const compact = String(extractedText || '').replace(/\s+/g, '');
    return compact.length < 20;
  }

  function buildSuffixedPdfName(originalName, suffix) {
    const base = String(originalName || 'document.pdf').trim() || 'document.pdf';
    const cleanSuffix = String(suffix || '').replace(/[^a-z0-9_-]/gi, '');
    if (!cleanSuffix) return base;
    if (/\.pdf$/i.test(base)) {
      return base.replace(/\.pdf$/i, `-${cleanSuffix}.pdf`);
    }
    return `${base}-${cleanSuffix}.pdf`;
  }

  return {
    evaluatePasswordStrength,
    computeSignaturePdfPlacement,
    parseCustomKeywords,
    findCustomRedactRegions,
    shouldRunOcrFallback,
    buildSuffixedPdfName
  };
});
