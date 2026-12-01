(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BgRemoverCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp01(v) {
    if (v <= 0) return 0;
    if (v >= 1) return 1;
    return v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }

  /**
   * Convert a model output tensor (Uint8Array or Float32Array) into a normalized
   * Float32Array alpha mask in [0, 1].
   */
  function normalizeMaskTensor(data, width, height, options) {
    const opts = options || {};
    const channels = Math.max(1, opts.channels || 1);
    const applySigmoid = !!opts.applySigmoid;
    const total = width * height;
    const out = new Float32Array(total);
    if (!data || total === 0) return out;

    let maxVal = -Infinity;
    let minVal = Infinity;
    for (let i = 0; i < total; i++) {
      let v = data[i * channels];
      if (!Number.isFinite(v)) v = 0;
      if (applySigmoid) {
        v = 1 / (1 + Math.exp(-v));
      }
      out[i] = v;
      if (v > maxVal) maxVal = v;
      if (v < minVal) minVal = v;
    }

    // If values are 0..255 bytes/floats (maxVal > 1.05), scale down by 255
    if (!applySigmoid && maxVal > 1.05) {
      for (let i = 0; i < total; i++) {
        out[i] = clamp01(out[i] / 255);
      }
      return out;
    }

    // If values are already in [0, 1] (normal probability matte), clamp safely
    if (minVal >= -0.01 && maxVal <= 1.01) {
      for (let i = 0; i < total; i++) {
        out[i] = clamp01(out[i]);
      }
      return out;
    }

    // Fallback min-max normalization if uncalibrated logits slipped through
    const span = maxVal - minVal;
    if (span > 1e-6) {
      for (let i = 0; i < total; i++) {
        out[i] = clamp01((out[i] - minVal) / span);
      }
    } else {
      out.fill(maxVal > 0 ? 1 : 0);
    }
    return out;
  }

  /**
   * Bilinear resize of a single-channel Float32Array field.
   */
  function resizeFloatField(src, srcW, srcH, dstW, dstH, clampOutput) {
    if (srcW === dstW && srcH === dstH) {
      return new Float32Array(src);
    }
    const dst = new Float32Array(dstW * dstH);
    if (!src || srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return dst;

    const scaleX = srcW / dstW;
    const scaleY = srcH / dstH;

    for (let y = 0; y < dstH; y++) {
      const sy = (y + 0.5) * scaleY - 0.5;
      const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
      const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
      const fy = Math.max(0, Math.min(1, sy - y0));
      const row0 = y0 * srcW;
      const row1 = y1 * srcW;
      const dstRow = y * dstW;

      for (let x = 0; x < dstW; x++) {
        const sx = (x + 0.5) * scaleX - 0.5;
        const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
        const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
        const fx = Math.max(0, Math.min(1, sx - x0));

        const v00 = src[row0 + x0];
        const v10 = src[row0 + x1];
        const v01 = src[row1 + x0];
        const v11 = src[row1 + x1];

        const top = v00 + (v10 - v00) * fx;
        const bot = v01 + (v11 - v01) * fx;
        const val = top + (bot - top) * fy;
        dst[dstRow + x] = clampOutput ? clamp01(val) : val;
      }
    }
    return dst;
  }

  /**
   * Bilinear resize of a single-channel Float32Array alpha mask [0, 1].
   */
  function resizeAlphaMask(src, srcW, srcH, dstW, dstH) {
    return resizeFloatField(src, srcW, srcH, dstW, dstH, true);
  }

  /**
   * Single-pass O(w * h) separable sliding-window box mean (clamped borders).
   */
  function boxMean(src, w, h, radius, tmpBuf, dstBuf) {
    const r = Math.max(0, Math.round(radius || 0));
    const total = w * h;
    const dst = dstBuf && dstBuf.length === total ? dstBuf : new Float32Array(total);
    if (r === 0 || total === 0) {
      dst.set(src);
      return dst;
    }

    const tmp = tmpBuf && tmpBuf.length === total ? tmpBuf : new Float32Array(total);
    const invWin = 1 / (2 * r + 1);

    // Horizontal pass
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const firstVal = src[row];
      const lastVal = src[row + w - 1];
      let acc = firstVal * (r + 1);
      for (let i = 1; i <= r; i++) {
        acc += src[row + (i < w ? i : w - 1)];
      }
      tmp[row] = acc * invWin;
      for (let x = 1; x < w; x++) {
        const addVal = x + r < w ? src[row + x + r] : lastVal;
        const remVal = x - r - 1 >= 0 ? src[row + x - r - 1] : firstVal;
        acc += addVal - remVal;
        tmp[row + x] = acc * invWin;
      }
    }

    // Vertical pass
    for (let x = 0; x < w; x++) {
      const firstVal = tmp[x];
      const lastVal = tmp[(h - 1) * w + x];
      let acc = firstVal * (r + 1);
      for (let i = 1; i <= r; i++) {
        acc += tmp[(i < h ? i : h - 1) * w + x];
      }
      dst[x] = acc * invWin;
      for (let y = 1; y < h; y++) {
        const addVal = y + r < h ? tmp[(y + r) * w + x] : lastVal;
        const remVal = y - r - 1 >= 0 ? tmp[(y - r - 1) * w + x] : firstVal;
        acc += addVal - remVal;
        dst[y * w + x] = acc * invWin;
      }
    }

    return dst;
  }

  /**
   * O(w * h) separable sliding-window box blur (3 passes approximate Gaussian).
   * Fast even on large photos with radius up to 10+.
   */
  function slidingBoxBlurAlpha(src, w, h, radius) {
    const r = Math.max(0, Math.round(radius || 0));
    const total = w * h;
    const dst = new Float32Array(src);
    if (r === 0 || total === 0) return dst;

    const tmp = new Float32Array(total);
    for (let pass = 0; pass < 3; pass++) {
      boxMean(dst, w, h, r, tmp, dst);
    }
    return dst;
  }

  /**
   * Fast 3-Channel RGB Color Guided Filter (He & Sun) guided by full-resolution RGB.
   * Separates isoluminant color boundaries (e.g. bright red/blue feathers vs green foliage)
   * using closed-form 3x3 covariance inversion, with image-size adaptive radius and
   * outward-halo guarding so small images are never smeared and interiors never punch through.
   */
  function guidedFilterAlpha(origRgba, alpha, w, h, options) {
    const opts = options || {};
    const total = w * h;
    if (!origRgba || !alpha || total === 0) return new Float32Array(alpha || 0);

    const autoRadius = Math.max(2, Math.min(5, Math.round(Math.min(w, h) * 0.012)));
    const radius = opts.radius !== undefined
      ? Math.max(1, Math.min(16, Math.round(opts.radius)))
      : autoRadius;
    const eps = Math.max(1e-5, opts.eps !== undefined ? Number(opts.eps) : 0.0015);
    const strength = clamp01(opts.strength !== undefined ? Number(opts.strength) : 0.9);
    if (strength <= 0) return new Float32Array(alpha);

    const rFull = new Float32Array(total);
    const gFull = new Float32Array(total);
    const bFull = new Float32Array(total);
    const inv255 = 1 / 255;
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      rFull[i] = origRgba[o] * inv255;
      gFull[i] = origRgba[o + 1] * inv255;
      bFull[i] = origRgba[o + 2] * inv255;
    }

    // Fast Guided Filter subsampling for large images (4x faster, identical edge snapping)
    const maxDim = Math.max(w, h);
    const sub = maxDim > 1100 ? 2 : 1;
    const sw = Math.max(1, Math.round(w / sub));
    const sh = Math.max(1, Math.round(h / sub));
    const sTotal = sw * sh;
    const sr = Math.max(1, Math.round(radius / sub));

    const R = sub === 1 ? rFull : resizeFloatField(rFull, w, h, sw, sh, true);
    const G = sub === 1 ? gFull : resizeFloatField(gFull, w, h, sw, sh, true);
    const B = sub === 1 ? bFull : resizeFloatField(bFull, w, h, sw, sh, true);
    const P = sub === 1 ? alpha : resizeFloatField(alpha, w, h, sw, sh, true);

    const tmp = new Float32Array(sTotal);
    const meanR = boxMean(R, sw, sh, sr, tmp);
    const meanG = boxMean(G, sw, sh, sr, tmp);
    const meanB = boxMean(B, sw, sh, sr, tmp);
    const meanP = boxMean(P, sw, sh, sr, tmp);

    const prod = new Float32Array(sTotal);

    function meanProduct(A, C) {
      for (let i = 0; i < sTotal; i++) prod[i] = A[i] * C[i];
      return boxMean(prod, sw, sh, sr, tmp);
    }

    const corrRR = meanProduct(R, R);
    const corrRG = meanProduct(R, G);
    const corrRB = meanProduct(R, B);
    const corrGG = meanProduct(G, G);
    const corrGB = meanProduct(G, B);
    const corrBB = meanProduct(B, B);

    const corrRP = meanProduct(R, P);
    const corrGP = meanProduct(G, P);
    const corrBP = meanProduct(B, P);

    const aR = new Float32Array(sTotal);
    const aG = new Float32Array(sTotal);
    const aB = new Float32Array(sTotal);
    const bCoef = new Float32Array(sTotal);

    for (let i = 0; i < sTotal; i++) {
      const mR = meanR[i], mG = meanG[i], mB = meanB[i], mP = meanP[i];
      const vRR = corrRR[i] - mR * mR + eps;
      const vRG = corrRG[i] - mR * mG;
      const vRB = corrRB[i] - mR * mB;
      const vGG = corrGG[i] - mG * mG + eps;
      const vGB = corrGB[i] - mG * mB;
      const vBB = corrBB[i] - mB * mB + eps;

      const covRP = corrRP[i] - mR * mP;
      const covGP = corrGP[i] - mG * mP;
      const covBP = corrBP[i] - mB * mP;

      // Exact cofactor inverse of symmetric 3x3 matrix (Sigma + eps * I)
      const c00 = vGG * vBB - vGB * vGB;
      const c01 = vGB * vRB - vRG * vBB;
      const c02 = vRG * vGB - vGG * vRB;
      const c11 = vRR * vBB - vRB * vRB;
      const c12 = vRG * vRB - vRR * vGB;
      const c22 = vRR * vGG - vRG * vRG;

      const det = vRR * c00 + vRG * c01 + vRB * c02;
      if (det > 1e-12) {
        const invDet = 1 / det;
        const ar = (c00 * covRP + c01 * covGP + c02 * covBP) * invDet;
        const ag = (c01 * covRP + c11 * covGP + c12 * covBP) * invDet;
        const ab = (c02 * covRP + c12 * covGP + c22 * covBP) * invDet;
        aR[i] = ar;
        aG[i] = ag;
        aB[i] = ab;
        bCoef[i] = mP - ar * mR - ag * mG - ab * mB;
      } else {
        aR[i] = 0;
        aG[i] = 0;
        aB[i] = 0;
        bCoef[i] = mP;
      }
    }

    const meanARSub = boxMean(aR, sw, sh, sr, tmp);
    const meanAGSub = boxMean(aG, sw, sh, sr, tmp);
    const meanABSub = boxMean(aB, sw, sh, sr, tmp);
    const meanBSub = boxMean(bCoef, sw, sh, sr, tmp);

    const meanAR = sub === 1 ? meanARSub : resizeFloatField(meanARSub, sw, sh, w, h, false);
    const meanAG = sub === 1 ? meanAGSub : resizeFloatField(meanAGSub, sw, sh, w, h, false);
    const meanAB = sub === 1 ? meanABSub : resizeFloatField(meanABSub, sw, sh, w, h, false);
    const meanBFull = sub === 1 ? meanBSub : resizeFloatField(meanBSub, sw, sh, w, h, false);
    const meanPFull = sub === 1 ? meanP : resizeFloatField(meanP, sw, sh, w, h, true);

    const out = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const origA = clamp01(alpha[i]);
      const localMean = meanPFull[i];
      // Edge band peaks at localMean = 0.5, drops to 0 in solid interior (>= 0.96) or far background (<= 0.04)
      const band = clamp01(Math.min(localMean, 1 - localMean) * 12);
      if (band <= 0.001) {
        out[i] = origA;
        continue;
      }
      let q = clamp01(meanAR[i] * rFull[i] + meanAG[i] * gFull[i] + meanAB[i] * bFull[i] + meanBFull[i]);
      // Prevent outward halo bloat when origA is already nearly transparent background
      if (origA < 0.15 && q > origA) {
        q = origA + (q - origA) * 0.25;
      }
      const blend = band * strength;
      out[i] = clamp01(origA + (q - origA) * blend);
    }

    return out;
  }

  /**
   * Pure-Core F/B Color Unmixing & Foreground Decontamination.
   * Estimates clean foreground color F exclusively from pure interior pixels (a >= 0.82)
   * and local background color B from pure background pixels (a <= 0.12), then solves
   * F = (I - (1 - a) * B) / a fused with F_donor to eliminate dark/green color halos and
   * suppress low-alpha background-colored edge fog without mutating origRgba.
   */
  function decontaminateForegroundRgba(origRgba, alpha, w, h, options) {
    const opts = options || {};
    const strength = clamp01(opts.strength !== undefined ? Number(opts.strength) : 0.9);
    const cleanHalo = opts.cleanHalo !== false;
    const total = w * h;
    if (!origRgba || !alpha || total === 0 || strength <= 0) {
      return compositeRgbaWithAlpha(origRgba, alpha);
    }

    // Work at up to 1024px on the long edge for smooth F/B fields while keeping output alpha 100% full-res
    const maxWorkDim = Math.max(64, Number(opts.maxWorkDim) || 1024);
    const maxDim = Math.max(w, h);
    const scale = maxDim > maxWorkDim ? maxWorkDim / maxDim : 1;
    const sw = Math.max(1, Math.round(w * scale));
    const sh = Math.max(1, Math.round(h * scale));
    const sTotal = sw * sh;

    // Pure interior foreground donors (a >= 0.82) + fallback mid donors (a >= 0.50) + pure background donors (a <= 0.12)
    const wfCore = new Float32Array(sTotal);
    const rfCore = new Float32Array(sTotal);
    const gfCore = new Float32Array(sTotal);
    const bfCore = new Float32Array(sTotal);

    const wfWide = new Float32Array(sTotal);
    const rfWide = new Float32Array(sTotal);
    const gfWide = new Float32Array(sTotal);
    const bfWide = new Float32Array(sTotal);

    const wbMask = new Float32Array(sTotal);
    const rbNum = new Float32Array(sTotal);
    const gbNum = new Float32Array(sTotal);
    const bbNum = new Float32Array(sTotal);

    function fillDonor(dIdx, sIdx) {
      const a = clamp01(alpha[sIdx]);
      const o = sIdx * 4;
      const r = origRgba[o], g = origRgba[o + 1], b = origRgba[o + 2];

      if (a >= 0.82) {
        const t = (a - 0.80) / 0.20;
        const wc = t * t;
        wfCore[dIdx] = wc;
        rfCore[dIdx] = r * wc;
        gfCore[dIdx] = g * wc;
        bfCore[dIdx] = b * wc;
      }
      if (a >= 0.50) {
        const tw = (a - 0.45) / 0.55;
        const ww = tw * tw * tw;
        wfWide[dIdx] = ww;
        rfWide[dIdx] = r * ww;
        gfWide[dIdx] = g * ww;
        bfWide[dIdx] = b * ww;
      }
      if (a <= 0.12) {
        const tb = (0.15 - a) / 0.15;
        const wb = tb * tb;
        wbMask[dIdx] = wb;
        rbNum[dIdx] = r * wb;
        gbNum[dIdx] = g * wb;
        bbNum[dIdx] = b * wb;
      }
    }

    if (sw === w && sh === h) {
      for (let i = 0; i < total; i++) fillDonor(i, i);
    } else {
      const stepX = w / sw;
      const stepY = h / sh;
      for (let y = 0; y < sh; y++) {
        const sy = Math.min(h - 1, Math.floor((y + 0.5) * stepY));
        const srcRow = sy * w;
        const dstRow = y * sw;
        for (let x = 0; x < sw; x++) {
          const sx = Math.min(w - 1, Math.floor((x + 0.5) * stepX));
          fillDonor(dstRow + x, srcRow + sx);
        }
      }
    }

    const rFine = Math.max(2, Math.min(8, Math.round(Math.min(sw, sh) * 0.015) || 2));
    const rWide = Math.max(rFine * 2 + 2, Math.min(26, rFine * 4));
    const tmp = new Float32Array(sTotal);

    // Pure-core fine foreground color estimate
    const wCoreFine = boxMean(wfCore, sw, sh, rFine, tmp);
    const rCoreFine = boxMean(rfCore, sw, sh, rFine, tmp);
    const gCoreFine = boxMean(gfCore, sw, sh, rFine, tmp);
    const bCoreFine = boxMean(bfCore, sw, sh, rFine, tmp);

    // Pure-core wide + mid fallback foreground color estimate
    const wCoreWide = boxMean(wfCore, sw, sh, rWide, tmp);
    const rCoreWide = boxMean(rfCore, sw, sh, rWide, tmp);
    const gCoreWide = boxMean(gfCore, sw, sh, rWide, tmp);
    const bCoreWide = boxMean(bfCore, sw, sh, rWide, tmp);

    const wFallback = boxMean(wfWide, sw, sh, rWide, tmp);
    const rFallback = boxMean(rfWide, sw, sh, rWide, tmp);
    const gFallback = boxMean(gfWide, sw, sh, rWide, tmp);
    const bFallback = boxMean(bfWide, sw, sh, rWide, tmp);

    // Local pure background color estimate (fine + wide fallback)
    const wBgFine = boxMean(wbMask, sw, sh, rFine + 1, tmp);
    const rBgFine = boxMean(rbNum, sw, sh, rFine + 1, tmp);
    const gBgFine = boxMean(gbNum, sw, sh, rFine + 1, tmp);
    const bBgFine = boxMean(bbNum, sw, sh, rFine + 1, tmp);

    const wBgWide = boxMean(wbMask, sw, sh, rWide, tmp);
    const rBgWide = boxMean(rbNum, sw, sh, rWide, tmp);
    const gBgWide = boxMean(gbNum, sw, sh, rWide, tmp);
    const bBgWide = boxMean(bbNum, sw, sh, rWide, tmp);

    const estFR = new Float32Array(sTotal);
    const estFG = new Float32Array(sTotal);
    const estFB = new Float32Array(sTotal);
    const estFConf = new Float32Array(sTotal);

    const estBR = new Float32Array(sTotal);
    const estBG = new Float32Array(sTotal);
    const estBB = new Float32Array(sTotal);
    const estBConf = new Float32Array(sTotal);

    for (let i = 0; i < sTotal; i++) {
      const wcf = wCoreFine[i];
      const wcw = wCoreWide[i];
      const wfb = wFallback[i];

      if (wcf > 1e-4) {
        const fR = rCoreFine[i] / wcf;
        const fG = gCoreFine[i] / wcf;
        const fB = bCoreFine[i] / wcf;
        if (wcw > 1e-4) {
          const wR = rCoreWide[i] / wcw;
          const wG = gCoreWide[i] / wcw;
          const wB = bCoreWide[i] / wcw;
          const mix = clamp01(wcf * 8);
          estFR[i] = wR + (fR - wR) * mix;
          estFG[i] = wG + (fG - wG) * mix;
          estFB[i] = wB + (fB - wB) * mix;
        } else {
          estFR[i] = fR; estFG[i] = fG; estFB[i] = fB;
        }
        estFConf[i] = clamp01(Math.max(wcf, wcw) * 10);
      } else if (wcw > 1e-5) {
        estFR[i] = rCoreWide[i] / wcw;
        estFG[i] = gCoreWide[i] / wcw;
        estFB[i] = bCoreWide[i] / wcw;
        estFConf[i] = clamp01(wcw * 10);
      } else if (wfb > 1e-5) {
        estFR[i] = rFallback[i] / wfb;
        estFG[i] = gFallback[i] / wfb;
        estFB[i] = bFallback[i] / wfb;
        estFConf[i] = clamp01(wfb * 8);
      }

      const wbf = wBgFine[i];
      const wbw = wBgWide[i];
      if (wbf > 1e-4) {
        estBR[i] = rBgFine[i] / wbf;
        estBG[i] = gBgFine[i] / wbf;
        estBB[i] = bBgFine[i] / wbf;
        estBConf[i] = clamp01(wbf * 8);
      } else if (wbw > 1e-5) {
        estBR[i] = rBgWide[i] / wbw;
        estBG[i] = gBgWide[i] / wbw;
        estBB[i] = bBgWide[i] / wbw;
        estBConf[i] = clamp01(wbw * 8);
      }
    }

    const out = new Uint8ClampedArray(origRgba.length);
    const mapX = sw / w;
    const mapY = sh / h;

    for (let y = 0; y < h; y++) {
      const row = y * w;
      const fy = sw === w && sh === h ? y : Math.max(0, Math.min(sh - 1, (y + 0.5) * mapY - 0.5));
      const y0 = Math.floor(fy);
      const y1 = Math.min(sh - 1, y0 + 1);
      const wy = fy - y0;
      const sRow0 = y0 * sw;
      const sRow1 = y1 * sw;

      for (let x = 0; x < w; x++) {
        const idx = row + x;
        const o = idx * 4;
        const a = clamp01(alpha[idx]);
        const origR = origRgba[o];
        const origG = origRgba[o + 1];
        const origB = origRgba[o + 2];

        // Keep solid interior pixels 100% untouched for lossless crisp detail
        if (a >= 0.985) {
          out[o] = origR;
          out[o + 1] = origG;
          out[o + 2] = origB;
          out[o + 3] = Math.round(a * 255);
          continue;
        }

        let fr, fg, fb, fConf, br, bg, bb, bConf;
        if (sw === w && sh === h) {
          fConf = estFConf[idx];
          fr = estFR[idx]; fg = estFG[idx]; fb = estFB[idx];
          bConf = estBConf[idx];
          br = estBR[idx]; bg = estBG[idx]; bb = estBB[idx];
        } else {
          const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) * mapX - 0.5));
          const x0 = Math.floor(fx);
          const x1 = Math.min(sw - 1, x0 + 1);
          const wx = fx - x0;
          const i00 = sRow0 + x0;
          const i10 = sRow0 + x1;
          const i01 = sRow1 + x0;
          const i11 = sRow1 + x1;
          const w00 = (1 - wx) * (1 - wy);
          const w10 = wx * (1 - wy);
          const w01 = (1 - wx) * wy;
          const w11 = wx * wy;
          fConf = estFConf[i00] * w00 + estFConf[i10] * w10 + estFConf[i01] * w01 + estFConf[i11] * w11;
          fr = estFR[i00] * w00 + estFR[i10] * w10 + estFR[i01] * w01 + estFR[i11] * w11;
          fg = estFG[i00] * w00 + estFG[i10] * w10 + estFG[i01] * w01 + estFG[i11] * w11;
          fb = estFB[i00] * w00 + estFB[i10] * w10 + estFB[i01] * w01 + estFB[i11] * w11;
          bConf = estBConf[i00] * w00 + estBConf[i10] * w10 + estBConf[i01] * w01 + estBConf[i11] * w11;
          br = estBR[i00] * w00 + estBR[i10] * w10 + estBR[i01] * w01 + estBR[i11] * w11;
          bg = estBG[i00] * w00 + estBG[i10] * w10 + estBG[i01] * w01 + estBG[i11] * w11;
          bb = estBB[i00] * w00 + estBB[i10] * w10 + estBB[i01] * w01 + estBB[i11] * w11;
        }

        if (fConf <= 0.01) {
          out[o] = origR;
          out[o + 1] = origG;
          out[o + 2] = origB;
          out[o + 3] = Math.round(a * 255);
          continue;
        }

        // Physics color unmixing: F_unmix = (I - (1 - a) * B) / max(a, 0.30)
        // Fused with pure-core foreground donor F_donor to keep feather/hair color crisp without noise
        let cleanR = fr, cleanG = fg, cleanB = fb;
        if (bConf > 0.15 && a > 0.22) {
          const invA = 1 / Math.max(a, 0.30);
          const uR = Math.max(0, Math.min(255, (origR - (1 - a) * br) * invA));
          const uG = Math.max(0, Math.min(255, (origG - (1 - a) * bg) * invA));
          const uB = Math.max(0, Math.min(255, (origB - (1 - a) * bb) * invA));
          const unmixW = smoothstep(0.25, 0.90, a) * 0.65 * bConf;
          cleanR = fr + (uR - fr) * unmixW;
          cleanG = fg + (uG - fg) * unmixW;
          cleanB = fb + (uB - fb) * unmixW;
        }

        // Smooth transition from untouched solid interior (a >= 0.985) to full decontamination (a <= 0.78)
        const edgeFactor = 1 - smoothstep(0.78, 0.985, a);
        const blend = edgeFactor * strength * fConf;

        let outAlpha = a;
        // Suppress low-alpha translucent background fog when edge color matches B much closer than F
        if (cleanHalo && a > 0.004 && a < 0.48 && fConf > 0.25 && bConf > 0.25) {
          const dFR = fr - br, dFG = fg - bg, dFB = fb - bb;
          const distFB = Math.sqrt(dFR * dFR + dFG * dFG + dFB * dFB);
          if (distFB > 42) {
            const dIBR = origR - br, dIBG = origG - bg, dIBB = origB - bb;
            const dIFR = origR - fr, dIFG = origG - fg, dIFB = origB - fb;
            const distIB = Math.sqrt(dIBR * dIBR + dIBG * dIBG + dIBB * dIBB);
            const distIF = Math.sqrt(dIFR * dIFR + dIFG * dIFG + dIFB * dIFB);
            const fgAffinity = distIB / (distIB + distIF + 1e-3);
            if (fgAffinity < 0.34) {
              const haloKeep = smoothstep(0.08, 0.34, fgAffinity);
              outAlpha = a * (1 - strength * (1 - haloKeep));
            }
          }
        }

        out[o] = Math.round(origR + (cleanR - origR) * blend);
        out[o + 1] = Math.round(origG + (cleanG - origG) * blend);
        out[o + 2] = Math.round(origB + (cleanB - origB) * blend);
        out[o + 3] = Math.round(clamp01(outAlpha) * 255);
      }
    }

    return out;
  }

  /**
   * Detect a padded bounding box around the segmented subject for 2-Pass Smart Crop HD refinement.
   * Uses generous background context padding so Pass 2 retains global foreground/background cues.
   * Returns { x, y, w, h, areaRatio, shouldRefine }.
   */
  function computeSubjectCropBox(alpha, w, h, options) {
    const opts = options || {};
    const threshold = opts.threshold !== undefined ? Number(opts.threshold) : 0.25;
    const padFraction = opts.padFraction !== undefined ? Number(opts.padFraction) : 0.35;
    const maxAreaRatio = opts.maxAreaRatio !== undefined ? Number(opts.maxAreaRatio) : 0.45;
    const maxDimRatio = opts.maxDimRatio !== undefined ? Number(opts.maxDimRatio) : 0.75;

    if (!alpha || w <= 0 || h <= 0) {
      return { x: 0, y: 0, w: w || 0, h: h || 0, areaRatio: 0, shouldRefine: false };
    }

    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (alpha[row + x] >= threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX || maxY < minY) {
      return { x: 0, y: 0, w: w, h: h, areaRatio: 0, shouldRefine: false };
    }

    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    const areaRatio = (boxW * boxH) / (w * h);
    const dimRatio = Math.max(boxW / w, boxH / h);

    if (boxW < 16 || boxH < 16 || areaRatio > maxAreaRatio || dimRatio > maxDimRatio) {
      return { x: 0, y: 0, w: w, h: h, areaRatio: areaRatio, shouldRefine: false };
    }

    const pad = Math.max(24, Math.round(Math.max(boxW, boxH) * padFraction));
    const x0 = Math.max(0, minX - pad);
    const y0 = Math.max(0, minY - pad);
    const x1 = Math.min(w, maxX + 1 + pad);
    const y1 = Math.min(h, maxY + 1 + pad);
    const cropW = x1 - x0;
    const cropH = y1 - y0;

    // Only refine if the padded crop is meaningfully smaller than the full image
    if ((cropW * cropH) / (w * h) > 0.78) {
      return { x: 0, y: 0, w: w, h: h, areaRatio: areaRatio, shouldRefine: false };
    }

    return {
      x: x0,
      y: y0,
      w: cropW,
      h: cropH,
      areaRatio: areaRatio,
      shouldRefine: true
    };
  }

  /**
   * Seamlessly merge a high-detail cropped alpha pass back into the full-frame alpha mask.
   * Constrains Pass 2 to a soft safety envelope around Pass 1's foreground so Pass 2 sharpens
   * hair/edges/fine cutouts without ever hallucinating false blobs in distant background corners.
   */
  function mergeCropAlpha(baseAlpha, fullW, fullH, cropAlpha, box) {
    const out = new Float32Array(baseAlpha);
    if (!cropAlpha || !box || box.w <= 0 || box.h <= 0) return out;

    const cropTotal = box.w * box.h;
    // Extract Pass-1 crop slice and build a generous soft dilated envelope around the Pass-1 subject
    const baseSlice = new Float32Array(cropTotal);
    for (let cy = 0; cy < box.h; cy++) {
      const fy = box.y + cy;
      if (fy < 0 || fy >= fullH) continue;
      const dstRow = cy * box.w;
      const srcRow = fy * fullW;
      for (let cx = 0; cx < box.w; cx++) {
        const fx = box.x + cx;
        if (fx >= 0 && fx < fullW) {
          baseSlice[dstRow + cx] = baseAlpha[srcRow + fx] > 0.08 ? 1 : 0;
        }
      }
    }

    // Dilate safety band (~4% of crop min dim, clamped 6..18px) via fast box mean + ramp
    const safetyRadius = Math.max(6, Math.min(18, Math.round(Math.min(box.w, box.h) * 0.045)));
    const expanded = boxMean(baseSlice, box.w, box.h, safetyRadius);
    const feather = Math.max(4, Math.min(24, Math.round(Math.min(box.w, box.h) * 0.05)));
    const touchesLeft = box.x === 0;
    const touchesRight = box.x + box.w >= fullW;
    const touchesTop = box.y === 0;
    const touchesBottom = box.y + box.h >= fullH;

    for (let cy = 0; cy < box.h; cy++) {
      const fy = box.y + cy;
      if (fy < 0 || fy >= fullH) continue;

      let wy = 1;
      if (!touchesTop && cy < feather) wy = Math.min(wy, cy / feather);
      if (!touchesBottom && box.h - 1 - cy < feather) wy = Math.min(wy, (box.h - 1 - cy) / feather);

      const dstRow = fy * fullW;
      const srcRow = cy * box.w;

      for (let cx = 0; cx < box.w; cx++) {
        const fx = box.x + cx;
        if (fx < 0 || fx >= fullW) continue;

        let wx = 1;
        if (!touchesLeft && cx < feather) wx = Math.min(wx, cx / feather);
        if (!touchesRight && box.w - 1 - cx < feather) wx = Math.min(wx, (box.w - 1 - cx) / feather);

        const cIdx = srcRow + cx;
        // Softly allow Pass 2 within the safety band around Pass 1, suppress distant hallucinations
        const safetyGate = smoothstep(0.01, 0.14, expanded[cIdx]);
        const safeCropVal = clamp01(cropAlpha[cIdx]) * safetyGate;

        const weight = wx * wy;
        const dstIdx = dstRow + fx;
        out[dstIdx] = clamp01(out[dstIdx] * (1 - weight) + safeCropVal * weight);
      }
    }
    return out;
  }

  /**
   * Refine an alpha mask non-destructively with optional guided edge-aware sharpening,
   * edge feathering, shift (shrink/expand), contrast tightening, and tiny-speckle removal.
   */
  function refineAlphaMask(rawAlpha, w, h, options) {
    const opts = options || {};
    const radius = Math.max(0, Math.min(12, Number(opts.smooth) || 0));
    const contrast = Math.max(0, Math.min(1, Number(opts.contrast) || 0));
    const shift = Math.max(-0.45, Math.min(0.45, Number(opts.shift) || 0));
    const threshold = Math.max(0, Math.min(0.25, opts.threshold !== undefined ? Number(opts.threshold) : 0.03));

    let alpha = new Float32Array(rawAlpha);

    if (opts.guidedFilter && opts.origRgba) {
      alpha = guidedFilterAlpha(opts.origRgba, alpha, w, h, {
        radius: opts.guidedRadius,
        eps: opts.guidedEps !== undefined ? opts.guidedEps : 0.0015,
        strength: opts.guidedStrength !== undefined ? opts.guidedStrength : 0.9
      });
    }

    if (radius > 0) {
      alpha = slidingBoxBlurAlpha(alpha, w, h, radius);
    }

    const factor = 1 + contrast * 6;
    const total = w * h;
    for (let i = 0; i < total; i++) {
      let a = alpha[i] + shift;
      a = (a - 0.5) * factor + 0.5;
      if (a <= threshold) a = 0;
      else if (a >= 1 - threshold) a = 1;
      alpha[i] = clamp01(a);
    }

    if (opts.removeSpeckles) {
      alpha = removeTinySpeckles(alpha, w, h, Math.max(4, Math.round(total * 0.00015)));
    }

    return alpha;
  }

  /**
   * Remove only tiny isolated opaque dust pixels using typed-array BFS (memory safe).
   */
  function removeTinySpeckles(alpha, w, h, maxSpeckleArea) {
    const total = w * h;
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const region = new Int32Array(Math.min(total, maxSpeckleArea + 8));

    for (let i = 0; i < total; i++) {
      if (visited[i] || alpha[i] < 0.5) continue;
      let head = 0;
      let tail = 0;
      let count = 0;
      let tooBig = false;
      visited[i] = 1;
      queue[tail++] = i;

      while (head < tail) {
        const idx = queue[head++];
        if (!tooBig) {
          if (count < maxSpeckleArea) {
            region[count++] = idx;
          } else {
            tooBig = true;
          }
        }
        const x = idx % w;
        const y = (idx - x) / w;
        if (x > 0) {
          const n = idx - 1;
          if (!visited[n] && alpha[n] >= 0.5) { visited[n] = 1; queue[tail++] = n; }
        }
        if (x + 1 < w) {
          const n = idx + 1;
          if (!visited[n] && alpha[n] >= 0.5) { visited[n] = 1; queue[tail++] = n; }
        }
        if (y > 0) {
          const n = idx - w;
          if (!visited[n] && alpha[n] >= 0.5) { visited[n] = 1; queue[tail++] = n; }
        }
        if (y + 1 < h) {
          const n = idx + w;
          if (!visited[n] && alpha[n] >= 0.5) { visited[n] = 1; queue[tail++] = n; }
        }
      }

      if (!tooBig && count < maxSpeckleArea) {
        for (let j = 0; j < count; j++) {
          alpha[region[j]] = 0;
        }
      }
    }
    return alpha;
  }

  /**
   * Composite an original RGBA Uint8ClampedArray with a Float32Array alpha mask [0, 1].
   * Returns a fresh Uint8ClampedArray (never mutates original image bytes).
   */
  function compositeRgbaWithAlpha(origRgba, alpha) {
    const out = new Uint8ClampedArray(origRgba.length);
    const total = alpha.length;
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      const a = Math.round(clamp01(alpha[i]) * 255);
      out[o] = origRgba[o];
      out[o + 1] = origRgba[o + 1];
      out[o + 2] = origRgba[o + 2];
      out[o + 3] = a;
    }
    return out;
  }

  /**
   * Compute background cover-fit draw rectangle for custom photo backgrounds.
   */
  function computeCoverRect(imgW, imgH, canvasW, canvasH) {
    if (!imgW || !imgH || !canvasW || !canvasH) {
      return { x: 0, y: 0, w: canvasW || 0, h: canvasH || 0 };
    }
    const scale = Math.max(canvasW / imgW, canvasH / imgH);
    const w = imgW * scale;
    const h = imgH * scale;
    return {
      x: (canvasW - w) / 2,
      y: (canvasH - h) / 2,
      w: w,
      h: h
    };
  }

  function computeComparePercent(clientX, rectLeft, rectWidth) {
    if (!rectWidth || rectWidth <= 0) return 50;
    const pct = ((clientX - rectLeft) / rectWidth) * 100;
    return Math.max(0, Math.min(100, pct));
  }

  /**
   * Return the best-first automatic fallback model cascade order.
   * Uses WASM-safe commercial models only (RMBG-1.4 -> MODNet) to avoid
   * WebGPU shader/buffer errors and Windows GPU TDR driver crashes.
   * Skips any model key that already failed in the current browser session.
   */
  function getModelCascadeOrder(options) {
    const opts = options || {};
    const failed = opts.failedKeys || [];
    const failedSet = failed instanceof Set ? failed : new Set(failed);
    const ranked = ['rmbg', 'modnet'];
    const remaining = ranked.filter(function (k) { return !failedSet.has(k); });
    // If every model previously failed (e.g., temporary offline drop), retry full cascade cleanly
    return remaining.length ? remaining : ranked.slice();
  }

  return {
    normalizeMaskTensor: normalizeMaskTensor,
    resizeAlphaMask: resizeAlphaMask,
    boxMean: boxMean,
    slidingBoxBlurAlpha: slidingBoxBlurAlpha,
    guidedFilterAlpha: guidedFilterAlpha,
    decontaminateForegroundRgba: decontaminateForegroundRgba,
    computeSubjectCropBox: computeSubjectCropBox,
    mergeCropAlpha: mergeCropAlpha,
    refineAlphaMask: refineAlphaMask,
    removeTinySpeckles: removeTinySpeckles,
    compositeRgbaWithAlpha: compositeRgbaWithAlpha,
    computeCoverRect: computeCoverRect,
    computeComparePercent: computeComparePercent,
    getModelCascadeOrder: getModelCascadeOrder
  };
});
