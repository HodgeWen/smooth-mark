import {
  StreamAttr,
  StreamToken,
  type MarkdownStream,
  type MarkdownStreamHandler,
  type StreamAttrType,
  type StreamTokenType,
} from './types'

export { StreamAttr, StreamToken }
export type { MarkdownStream, MarkdownStreamHandler, StreamAttrType, StreamTokenType }

const B_BQ = 1
const B_UL = 2
const B_OL = 3
const B_CON = 4
const B_TBL = 5

const L_NONE = 0
const L_BLK = 1
const L_ITEM = 2

const M_LINE = 0
const M_IN = 1
const M_FENCE = 2
const M_IND = 3
const M_MATH_B = 4
const M_HTML_B = 5
const M_TSEP = 6
const M_TROW = 7
const M_CODE = 8
const M_MATH = 9
const M_URL = 10
const M_TAG = 11
const M_AUTO = 12
const M_TASK = 13

const D_NONE = 0
const D_STAR = 1
const D_UNDER = 2
const D_TILDE = 3
const D_TICK = 4
const D_ESC = 5
const D_BANG = 6
const D_LINK = 7
const D_IMG = 8
const D_RBRK = 9

const URL_PRE = ['', 'h', 'ht', 'htt', 'http', 'https', 'http:', 'http:/', 'https:', 'https:/']
const ALIGNS = ['', 'left', 'center', 'right']
const HTML_TAGS =
  ' address article aside audio blockquote br canvas center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr iframe li main menu nav noscript object ol p pre script section style summary svg table tbody td template tfoot th thead tr ul video '

let iStop: Uint8Array | undefined
let bStart: Uint8Array | undefined

function getStops(): [Uint8Array, Uint8Array] {
  if (!iStop) {
    iStop = new Uint8Array(128)
    for (const c of '\n\r*_`~[]!()<>$\\|:') iStop[c.charCodeAt(0)] = 1
    bStart = new Uint8Array(128)
    for (const c of ' \t\n\r>#-*+0123456789`~$:<|') bStart[c.charCodeAt(0)] = 1
  }
  return [iStop, bStart!]
}

function isAlpha(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

function isWord(c: number): boolean {
  return isAlpha(c) || (c >= 48 && c <= 57)
}

function isSp(c: number): boolean {
  return c === 32 || c === 9
}

function isPunct(c: number): boolean {
  return (
    (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126)
  )
}

function matchHttp(s: string, st: number, en: number, pw: boolean, full: boolean): number {
  const rl = en - st
  for (let k = rl < 5 ? rl : 5; k >= (full ? 4 : 1); k--) {
    let ok = true
    for (let j = 0; j < k; j++) {
      if (s.charCodeAt(en - k + j) !== 'https'.charCodeAt(j)) {
        ok = false
        break
      }
    }
    if (ok && (k === rl ? !pw : !isWord(s.charCodeAt(en - k - 1)))) return k
  }
  return 0
}

/** 创建零分配、单遍乐观 push 的 Markdown 事件流。 */
export function createMarkdownStream(h: MarkdownStreamHandler): MarkdownStream {
  const [IS, BS] = getStops()
  const attr = h.attr ? h.attr.bind(h) : undefined
  const onBlock = h.block ? h.block.bind(h) : undefined

  let stk = new Uint8Array(64)
  const m = new Uint8Array(224) // [0..31]bKind [32..63]bMark [64..95]bCont [96..127]iTok [128..159]iDel [160..223]aligns
  const p16 = new Uint16Array(96) // [0..31]bPos [32..63]bItem [64..95]iPos
  // 深度超过 32 时才惰性分配溢出数组，常态热路径保持 const 定长偏移与零额外分配
  let ovB: number[] | undefined
  let ovI: number[] | undefined
  let sp = 0
  let bc = 0
  let isp = 0
  let tCols = 0
  let tCol = 0
  let cellTok = 28
  let indPos = 0
  let indCol = 0

  let totalInput = 0
  let openAt = 0
  let closeAt = 0
  let lBufStart = 0
  let rBufStart = 0
  let tHeadStart = 0
  let tHeadEnd = 0
  let tSepStart = 0
  let tSepEnd = 0

  let doc = false
  let mode = M_LINE
  let lk = L_NONE
  let lp = 0
  let afterBlk = false
  let pw = false
  let fCh = 0
  let fLen = 0
  let rawBody = false
  let cTicks = 0
  let cMatch = 0
  let cNl = false
  let indStrip = 0
  let pend = D_NONE
  let pCnt = 0
  let uPre = 0
  let uPar = 0
  let uImg = false
  let cellOn = false
  let inTRow = false
  let lBuf = ''
  let rBuf = ''
  let tHead = ''
  let tSep = ''
  let tagB = ''
  let uBuf = ''
  let tkB = ''

  function open(t: number): void {
    if (sp === stk.length) {
      const nx = new Uint8Array(sp * 2)
      nx.set(stk)
      stk = nx
    }
    const top = onBlock !== undefined && sp === 1
    stk[sp++] = t
    if (top) onBlock!('open', t as StreamTokenType, openAt)
    h.open(t as StreamTokenType)
  }
  function closeTop(): void {
    const t = stk[--sp]!
    h.close(t as StreamTokenType)
    if (onBlock !== undefined && sp === 1 && t !== 1) {
      onBlock('close', t as StreamTokenType, closeAt)
    }
  }
  function closeTo(d: number): void {
    while (sp > d) {
      const t = stk[--sp]!
      h.close(t as StreamTokenType)
      if (onBlock !== undefined && sp === 1 && t !== 1) {
        onBlock('close', t as StreamTokenType, closeAt)
      }
    }
  }
  function closeInTop(): void {
    const k = --isp
    closeTo(k < 32 ? p16[64 + k]! : ovI![(k - 32) * 3 + 2]!)
  }
  function ensureDoc(): void {
    if (!doc) {
      doc = true
      open(1)
    }
  }
  const bK = (j: number) => (j < 32 ? m[j]! : ovB![(j - 32) * 5]!)
  const bM = (j: number) => (j < 32 ? m[32 + j]! : ovB![(j - 32) * 5 + 1]!)
  const bC = (j: number) => (j < 32 ? m[64 + j]! : ovB![(j - 32) * 5 + 2]!)
  const bP = (j: number) => (j < 32 ? p16[j]! : ovB![(j - 32) * 5 + 3]!)
  const bIt = (j: number) => (j < 32 ? p16[32 + j]! : ovB![(j - 32) * 5 + 4]!)
  const setBIt = (j: number, v: number) => {
    if (j < 32) p16[32 + j] = v
    else ovB![(j - 32) * 5 + 4] = v
  }
  const iD = (j: number) => (j < 32 ? m[128 + j]! : ovI![(j - 32) * 3 + 1]!)
  const iP = (j: number) => (j < 32 ? p16[64 + j]! : ovI![(j - 32) * 3 + 2]!)

  function closeIn(): void {
    if (isp > 0) {
      const d = p16[64]!
      isp = 0
      closeTo(d)
    }
  }
  function closeLeaf(): void {
    closeIn()
    if (lk === L_BLK) closeTo(lp)
    lk = L_NONE
  }
  function popBlk(): void {
    const k = --bc
    closeIn()
    lk = L_NONE
    closeTo(bP(k))
  }
  function pushBlk(k: number, t: number, mk: number, ct: number): void {
    if (bc < 32) {
      m[bc] = k
      m[32 + bc] = mk
      m[64 + bc] = ct
      p16[bc] = sp
      p16[32 + bc] = 0xffff
    } else {
      ovB ??= []
      const o = (bc - 32) * 5
      ovB[o] = k
      ovB[o + 1] = mk
      ovB[o + 2] = ct
      ovB[o + 3] = sp
      ovB[o + 4] = 0xffff
    }
    bc++
    open(t)
  }
  function closeTbls(): void {
    while (bc > 0 && bK(bc - 1) === B_TBL) popBlk()
  }
  function closeLists(ind: number, isMk = false): void {
    while (bc > 0) {
      const top = bc - 1
      const k = top < 32 ? m[top]! : ovB![(top - 32) * 5]!
      if (k !== B_UL && k !== B_OL) break
      const v = top < 32 ? m[(isMk ? 32 : 64) + top]! : ovB![(top - 32) * 5 + (isMk ? 1 : 2)]!
      if (v <= ind) break
      popBlk()
    }
  }
  function closeBq(target: number): void {
    let n = 0
    for (let j = 0; j < bc; j++) if (bK(j) === B_BQ) n++
    while (n > target && bc > 0) {
      const k = bK(bc - 1)
      popBlk()
      if (k === B_BQ) n--
    }
  }
  function preBlk(ind: number): void {
    closeLeaf()
    closeLists(ind)
    ensureDoc()
    afterBlk = false
  }
  function ensureLeaf(): void {
    ensureDoc()
    if (lk !== L_NONE) return
    const top = bc - 1
    if (top >= 0 && (bK(top) === B_UL || bK(top) === B_OL) && !afterBlk) {
      const it = bIt(top)
      if (it !== 0xffff) {
        lp = it
        lk = L_ITEM
        return
      }
    }
    lp = sp
    lk = L_BLK
    open(2)
  }
  function flushUrl(): void {
    if (uPre > 0) {
      h.text(URL_PRE[uPre]!)
      pw = uPre <= 5
      uPre = 0
    }
  }
  function plain(s: string): void {
    if (!s) return
    ensureLeaf()
    h.text(s)
    pw = isWord(s.charCodeAt(s.length - 1))
  }
  function emitSelf(t: number, a?: number, v?: string, txt?: string): void {
    open(t)
    if (a && v !== undefined) attr?.(a as StreamAttrType, v)
    if (txt !== undefined) h.text(txt)
    closeTop()
  }
  function openIn(t: number, d: number): void {
    ensureLeaf()
    if (isp < 32) {
      m[96 + isp] = t
      m[128 + isp] = d
      p16[64 + isp] = sp
    } else {
      ovI ??= []
      const o = (isp - 32) * 3
      ovI[o] = t
      ovI[o + 1] = d
      ovI[o + 2] = sp
    }
    isp++
    open(t)
  }
  function togIn(t: number, d: number): void {
    for (let j = isp - 1; j >= 0; j--) {
      if (
        j < 32
          ? m[96 + j] === t && m[128 + j] === d
          : ovI![(j - 32) * 3] === t && ovI![(j - 32) * 3 + 1] === d
      ) {
        isp = j
        closeTo(j < 32 ? p16[64 + j]! : ovI![(j - 32) * 3 + 2]!)
        return
      }
    }
    openIn(t, d)
  }
  function applyDel(d: number, n: number, nx: number): void {
    if (d === D_STAR || d === D_UNDER) {
      if (d === D_UNDER && pw && nx >= 0 && isWord(nx)) return plain('_'.repeat(n))
      for (; n >= 2; n -= 2) togIn(18, d)
      if (n) togIn(17, d)
      pw = false
    } else if (d === D_TILDE) {
      for (; n >= 2; n -= 2) togIn(19, d)
      if (n) plain('~')
    } else {
      cTicks = n
      cMatch = 0
      openIn(16, D_TICK)
      mode = M_CODE
    }
  }
  function flushPend(nx: number): void {
    const d = pend
    if (!d) return
    pend = D_NONE
    if (d <= D_TICK) {
      const c = pCnt
      pCnt = 0
      applyDel(d, c, nx)
    } else if (d === D_ESC) {
      if (nx === 10) {
        emitSelf(23)
        if (lk === L_BLK && stk[lp]! >= 3 && stk[lp]! <= 8) closeLeaf()
        pw = false
      } else plain(nx >= 0 && isPunct(nx) ? String.fromCharCode(nx) : '\\')
    } else if (d === D_BANG) {
      if (nx === 91) openIn(22, D_IMG)
      else plain('!')
    } else if (isp > 0 && (iD(isp - 1) === D_LINK || iD(isp - 1) === D_IMG)) {
      if (nx === 40) {
        uImg = iD(isp - 1) === D_IMG
        uBuf = ''
        uPar = 0
        mode = M_URL
      } else closeTo(iP(--isp))
    } else plain(']')
  }
  function endAuto(): void {
    const u = uBuf
    uBuf = ''
    let e = u.length
    while (e > 0 && '.,;:!?'.includes(u[e - 1]!)) e--
    if (e > 0) emitSelf(21, 1, u.slice(0, e), u.slice(0, e))
    if (e < u.length) h.text(u.slice(e))
    mode = M_IN
    pw = false
  }
  function flushEol(): void {
    if (pend) flushPend(-1)
    flushUrl()
    if (mode === M_AUTO) endAuto()
  }
  function startRaw(md: number, t: number): void {
    lp = sp
    lk = L_BLK
    open(t)
    rawBody = false
    rBuf = ''
    mode = md
  }
  // 零分配缩进扫描：结果写入标量 indPos / indCol
  function scanInd(s: string, p: number, max: number): void {
    let col = 0
    while (p < s.length && col < max) {
      const c = s.charCodeAt(p)
      if (c === 32) col++
      else if (c === 9) col += 4 - (col % 4)
      else break
      p++
    }
    indPos = p
    indCol = col
  }
  function driveIn(s: string, p: number): number {
    while (p < s.length) {
      if (mode === M_IN) p = wInline(s, p)
      else if (mode === M_CODE) p = wCode(s, p)
      else if (mode === M_MATH) p = wMath(s, p)
      else if (mode === M_URL) p = wUrl(s, p)
      else if (mode === M_TAG) p = wTag(s, p)
      else if (mode === M_AUTO) p = wAuto(s, p)
      else return p
    }
    return p
  }
  function consumeIn(s: string): void {
    const sv = mode
    mode = M_IN
    driveIn(s, 0)
    flushEol()
    if (mode === M_TAG && tagB) {
      plain(`<${tagB}`)
      tagB = ''
    } else if (mode === M_URL) {
      uBuf = ''
      if (isp > 0) closeTo(iP(--isp))
    } else if (mode === M_CODE) {
      if (cMatch !== cTicks && cMatch > 0) h.text('`'.repeat(cMatch))
      cMatch = 0
      if (isp > 0) closeTo(iP(--isp))
    } else if (mode === M_MATH && isp > 0) closeTo(iP(--isp))
    mode = sv
  }
  function enterIn(line: string, p: number, hasNl: boolean, isH: boolean): void {
    if (mode === M_TASK) {
      if (!hasNl) return
      if (tkB.length === 3 && tkB.charCodeAt(2) === 93) {
        emitSelf(13, 4, tkB.charCodeAt(1) !== 32 ? 'true' : 'false')
        tkB = ''
      } else if (tkB) {
        const t = tkB
        tkB = ''
        mode = M_IN
        consumeIn(t)
      }
      h.text('\n')
      pw = false
      mode = M_LINE
      return
    }
    if (p < line.length) {
      if (hasNl) consumeIn(line.slice(p))
      else {
        mode = M_IN
        driveIn(line, p)
        return
      }
    }
    if (!hasNl) {
      mode = M_IN
      return
    }
    if (isH) closeLeaf()
    else {
      h.text('\n')
      pw = false
    }
    mode = M_LINE
  }

  function emitTblHead(): void {
    const hd = tHead
    const sep = tSep.trim()
    const headStart = tHeadStart
    const headEnd = tHeadEnd
    const sepStart = tSepStart
    const sepEnd = tSepEnd
    tHead = tSep = ''
    mode = M_LINE
    const raw = sep.replace(/^\||\|$/g, '').split('|')
    let cols = 0
    let ok = sep.includes('|') && raw.length > 0
    if (ok) {
      for (const cell of raw) {
        const t = cell.trim()
        if (!/^:?-+:?$/.test(t)) {
          ok = false
          break
        }
        if (cols < 64) {
          const l = t.charCodeAt(0) === 58
          const r = t.charCodeAt(t.length - 1) === 58
          m[160 + cols++] = l && r ? 2 : r ? 3 : l ? 1 : 0
        }
      }
    }
    if (!ok || !cols) {
      if (onBlock !== undefined) {
        openAt = headStart
        closeAt = headEnd
      }
      ensureLeaf()
      consumeIn(hd)
      h.text('\n')
      if (onBlock !== undefined) closeAt = headEnd
      closeLeaf()
      if (sep) feed(`${sep}\n`, sepStart, sepEnd)
      return
    }
    tCols = cols
    ensureDoc()
    if (onBlock !== undefined) {
      closeAt = headStart
      openAt = headStart
    }
    closeLeaf()
    pushBlk(B_TBL, 25, 0, 0)
    let st = 0
    while (st < hd.length && isSp(hd.charCodeAt(st))) st++
    if (st < hd.length && hd.charCodeAt(st) === 124) st++
    open(26)
    tCol = 0
    cellOn = false
    inTRow = true
    cellTok = 27
    mode = M_TROW
    wTRow(`${hd}\n`, st)
    cellTok = 28
  }

  function procLine(line: string, hasNl: boolean, absStart: number, absEnd: number): void {
    if (onBlock !== undefined) {
      openAt = absStart
      closeAt = absStart
    }
    const n = line.length
    let i = 0
    let bq = 0
    while (i < n) {
      scanInd(line, i, 4)
      if (indPos < n && indCol <= 3 && line.charCodeAt(indPos) === 62) {
        bq++
        i = indPos + 1 + (indPos + 1 < n && line.charCodeAt(indPos + 1) === 32 ? 1 : 0)
      } else break
    }
    let obq = 0
    for (let k = 0; k < bc; k++) if (bK(k) === B_BQ) obq++
    if (bq < obq) {
      closeTbls()
      closeBq(bq)
    } else if (bq > obq) {
      closeTbls()
      closeLeaf()
      if (afterBlk) closeLists(0)
      ensureDoc()
      while (obq++ < bq) pushBlk(B_BQ, 9, 0, 0)
    }
    scanInd(line, i, 1e9)
    i = indPos
    const ind = indCol
    if (i >= n || line.charCodeAt(i) === 13) {
      closeTbls()
      closeLeaf()
      afterBlk = true
      mode = M_LINE
      return
    }
    if (bc > 0 && bK(bc - 1) === B_TBL) {
      if (line.charCodeAt(i) === 124) {
        open(26)
        tCol = 0
        cellOn = false
        inTRow = true
        mode = M_TROW
        wTRow(line, i + 1)
        if (hasNl) {
          flushEol()
          if (lk === L_BLK) closeLeaf()
          closeTop()
          inTRow = false
          mode = M_LINE
        }
        return
      }
      popBlk()
    }
    let lc = 0
    for (let k = bc - 1; k >= 0; k--) {
      const kd = bK(k)
      if (kd === B_UL || kd === B_OL) {
        lc = bC(k)
        break
      }
      if (kd === B_BQ || kd === B_CON) break
    }
    const ch = line.charCodeAt(i)

    if (ind - lc <= 3 && ch === 58 && line.startsWith(':::', i)) {
      const info = line.slice(i + 3).trim()
      if (!info) {
        for (let k = bc - 1; k >= 0; k--) {
          if (bK(k) === B_CON) {
            if (onBlock !== undefined) closeAt = absEnd
            while (bc > k) popBlk()
            afterBlk = false
            mode = M_LINE
            return
          }
          if (bK(k) === B_BQ) break
        }
      }
      preBlk(ind)
      pushBlk(B_CON, 33, ind, ind)
      if (info) attr?.(7, info)
      mode = M_LINE
      return
    }
    if ((ch === 96 || ch === 126) && ind - lc <= 3) {
      let f = i
      while (f < n && line.charCodeAt(f) === ch) f++
      if (f - i >= 3) {
        preBlk(ind)
        fCh = ch
        fLen = f - i
        const raw = line.slice(f).trim()
        const si = raw.indexOf(' ')
        startRaw(M_FENCE, 15)
        if (raw) attr?.(3, si === -1 ? raw : raw.slice(0, si))
        return
      }
    }
    if (ch === 36 && ind - lc <= 3 && line.charCodeAt(i + 1) === 36) {
      const t = line.slice(i + 2).trim()
      preBlk(ind)
      if (!t) return startRaw(M_MATH_B, 29)
      if (t.endsWith('$$')) {
        if (onBlock !== undefined) {
          openAt = absStart
          closeAt = absEnd
        }
        emitSelf(29, 0, undefined, t.slice(0, -2).trim() || undefined)
        mode = M_LINE
        return
      }
    }
    if (ch === 35 && ind <= 3) {
      let e = i
      while (e < n && line.charCodeAt(e) === 35 && e - i < 6) e++
      if (e === n || isSp(line.charCodeAt(e))) {
        preBlk(ind)
        lp = sp
        lk = L_BLK
        open(2 + e - i)
        while (e < n && isSp(line.charCodeAt(e))) e++
        if (onBlock !== undefined) closeAt = absEnd
        return enterIn(line, e, hasNl, true)
      }
    }
    if (ind <= 3 && (ch === 45 || ch === 42 || ch === 95)) {
      let cnt = 0
      let ok = true
      for (let k = i; k < n; k++) {
        const c = line.charCodeAt(k)
        if (c === ch) cnt++
        else if (c !== 32 && c !== 9 && c !== 13) {
          ok = false
          break
        }
      }
      if (ok && cnt >= 3) {
        preBlk(ind)
        if (onBlock !== undefined) {
          openAt = absStart
          closeAt = absEnd
        }
        emitSelf(24)
        mode = M_LINE
        return
      }
    }
    let ord = false
    let isLi = (ch === 45 || ch === 42 || ch === 43) && i + 1 < n && isSp(line.charCodeAt(i + 1))
    let dEnd = i
    if (!isLi && ch >= 48 && ch <= 57) {
      while (dEnd < n && line.charCodeAt(dEnd) >= 48 && line.charCodeAt(dEnd) <= 57) dEnd++
      if (
        dEnd - i < 10 &&
        dEnd + 1 < n &&
        (line.charCodeAt(dEnd) === 46 || line.charCodeAt(dEnd) === 41) &&
        isSp(line.charCodeAt(dEnd + 1))
      ) {
        ord = true
        isLi = true
      }
    }
    if (isLi) {
      const mEnd = ord ? dEnd + 1 : i + 1
      scanInd(line, mEnd, 1e9)
      const k = ord ? B_OL : B_UL
      closeLists(ind, true)
      const top = bc - 1
      if (top >= 0 && bK(top) === k && bM(top) === ind) {
        closeIn()
        lk = L_NONE
        const it = bIt(top)
        if (it !== 0xffff) closeTo(it)
        lp = sp
        setBIt(top, sp)
        open(12)
      } else {
        if (top >= 0 && bK(top) === (ord ? B_UL : B_OL) && bM(top) === ind) popBlk()
        ensureDoc()
        closeLeaf()
        pushBlk(k, ord ? 11 : 10, ind, ind + mEnd - i + indCol)
        if (ord) attr?.(5, line.slice(i, dEnd))
        lp = sp
        setBIt(bc - 1, sp)
        open(12)
      }
      lk = L_ITEM
      afterBlk = false
      tkB = ''
      mode = M_TASK
      return enterIn(line, indPos < n ? wTask(line, indPos) : n, hasNl, false)
    }
    if (ch === 124 && ind <= 3) {
      tHead = line
      tSep = ''
      if (onBlock !== undefined) {
        tHeadStart = absStart
        tHeadEnd = absEnd
      }
      mode = M_TSEP
      afterBlk = false
      return
    }
    if (ind <= 3 && ch === 60 && i + 1 < n) {
      const mt = /^<(?:[!?]|\/?([a-z][\w-]*)(?:[\s>/]|$))/i.exec(line.slice(i))
      if (mt && (!mt[1] || HTML_TAGS.includes(` ${mt[1].toLowerCase()} `))) {
        preBlk(ind)
        startRaw(M_HTML_B, 31)
        h.text(hasNl ? `${line}\n` : line)
        return
      }
    }
    if (ind - lc >= 4 && (lk === L_NONE || afterBlk)) {
      closeLeaf()
      ensureDoc()
      indStrip = lc + 4
      afterBlk = false
      startRaw(M_IND, 14)
      scanInd(line, 0, indStrip)
      h.text(hasNl ? `${line.slice(indPos)}\n` : line.slice(indPos))
      return
    }
    if (afterBlk && ind < lc) closeLists(ind)
    afterBlk = false
    ensureLeaf()
    enterIn(line, i, hasNl, false)
  }

  function wTask(s: string, start: number): number {
    let i = start
    while (i < s.length && mode === M_TASK) {
      const c = s.charCodeAt(i)
      const tl = tkB.length
      if (tl === 0 && isSp(c)) {
        i++
        continue
      }
      if ((tl === 0 && c === 91) || (tl === 1 && ' xX'.includes(s[i]!)) || (tl === 2 && c === 93)) {
        tkB += s[i++]!
        continue
      }
      if (tl === 3 && (c === 32 || c === 9 || c === 10 || c === 13)) {
        emitSelf(13, 4, tkB.charCodeAt(1) !== 32 ? 'true' : 'false')
        tkB = ''
        mode = M_IN
        if (isSp(c)) i++
        break
      }
      const t = tkB
      tkB = ''
      mode = M_IN
      if (t) wInline(t, 0)
      break
    }
    return i
  }

  function wTRow(s: string, start: number): number {
    const n = s.length
    let i = start
    while (i < n) {
      const c = s.charCodeAt(i)
      if (c === 10 || c === 124) {
        if (cellOn || c === 10) flushEol()
        if (lk === L_BLK) closeLeaf()
        tagB = uBuf = ''
        cMatch = uPar = 0
        cNl = false
        cellOn = false
        if (c === 10) {
          closeTop()
          inTRow = false
          mode = M_LINE
          return i + 1
        }
        mode = M_TROW
        i++
        continue
      }
      if (c === 13) {
        i++
        continue
      }
      if (!cellOn) {
        if (isSp(c)) {
          i++
          continue
        }
        cellOn = true
        lp = sp
        lk = L_BLK
        open(cellTok)
        const a = tCol < tCols ? m[160 + tCol]! : 0
        tCol++
        if (a) attr?.(6, ALIGNS[a]!)
      }
      const p = s.indexOf('|', i)
      const nl = s.indexOf('\n', i)
      const end = Math.min(n, p === -1 ? n : p, nl === -1 ? n : nl)
      if (end > i) {
        mode = M_IN
        let e = end
        if (cellTok === 27) while (e > i && isSp(s.charCodeAt(e - 1))) e--
        if (e > i) driveIn(i === 0 && e === n ? s : s.slice(i, e), 0)
        if (mode === M_IN) mode = M_TROW
      }
      i = end
    }
    return i
  }

  function wCode(s: string, st: number, absBase = -1): number {
    const n = s.length
    let i = st
    if (cNl) {
      while (i < n && isSp(s.charCodeAt(i))) i++
      if (i < n) {
        if (s.charCodeAt(i) === 10) {
          cMatch = 0
          cNl = false
          if (onBlock !== undefined && absBase >= 0) closeAt = absBase + st
          closeLeaf()
          afterBlk = true
          mode = M_LINE
          return i + 1
        }
        cNl = false
      }
      i = st
    }
    if (cMatch > 0 && s.charCodeAt(i) !== 96) {
      if (cMatch === cTicks) {
        cMatch = 0
        closeTo(iP(--isp))
        mode = M_IN
        return i
      }
      h.text('`'.repeat(cMatch))
      cMatch = 0
    }
    const tk = s.indexOf('`', i)
    const nl = s.indexOf('\n', i)
    if (nl !== -1 && (tk === -1 || nl < tk)) {
      h.text(s.slice(i, nl + 1))
      cNl = true
      return nl + 1
    }
    if (tk === -1) {
      h.text(i === 0 ? s : s.slice(i))
      return n
    }
    if (tk > i) h.text(s.slice(i, tk))
    let j = tk
    while (j < n && s.charCodeAt(j) === 96) j++
    cMatch += j - tk
    if (j < n) {
      if (cMatch === cTicks) {
        cMatch = 0
        closeTo(iP(--isp))
        mode = M_IN
        return j
      }
      h.text('`'.repeat(cMatch))
      cMatch = 0
    }
    return j
  }

  function wMath(s: string, st: number): number {
    const dl = s.indexOf('$', st)
    const nl = s.indexOf('\n', st)
    const hasNl = nl !== -1 && (dl === -1 || nl < dl)
    if (dl === -1 && nl === -1) {
      h.text(st === 0 ? s : s.slice(st))
      return s.length
    }
    const end = hasNl ? nl : dl
    if (end > st) h.text(s.slice(st, end))
    closeTo(iP(--isp))
    mode = M_IN
    return hasNl ? nl : dl + 1
  }

  function wUrl(s: string, st: number): number {
    const n = s.length
    if (!uPar && n - st > 32) {
      const rp = s.indexOf(')', st)
      const lp2 = s.indexOf('(', st)
      const nl = s.indexOf('\n', st)
      if ((lp2 === -1 || (rp !== -1 && rp < lp2)) && (nl === -1 || (rp !== -1 && rp < nl))) {
        if (rp !== -1) {
          const url = uBuf ? uBuf + s.slice(st, rp) : s.slice(st, rp)
          uBuf = ''
          attr?.(uImg ? 2 : 1, url)
          closeInTop()
          mode = M_IN
          return rp + 1
        }
        if (uBuf.length < 2048) uBuf += st === 0 ? s : s.slice(st)
        return n
      }
    }
    let i = st
    while (i < n) {
      const c = s.charCodeAt(i)
      if (c === 40) uPar++
      else if (c === 41) {
        if (!uPar) {
          if (i > st) uBuf += s.slice(st, i)
          attr?.(uImg ? 2 : 1, uBuf)
          uBuf = ''
          closeTo(iP(--isp))
          mode = M_IN
          return i + 1
        }
        uPar--
      } else if (c === 10) {
        uBuf = ''
        closeTo(iP(--isp))
        mode = M_IN
        return i
      }
      i++
    }
    if (i > st && uBuf.length < 2048) uBuf += st === 0 ? s : s.slice(st)
    return n
  }

  function wTag(s: string, st: number): number {
    const gt = s.indexOf('>', st)
    const nl = s.indexOf('\n', st)
    if (nl !== -1 && (gt === -1 || nl < gt)) {
      plain(`<${tagB}${s.slice(st, nl)}`)
      tagB = ''
      mode = M_IN
      return nl
    }
    if (gt === -1) {
      tagB += st === 0 ? s : s.slice(st)
      if (tagB.length >= 512) {
        plain(`<${tagB}`)
        tagB = ''
        mode = M_IN
      }
      return s.length
    }
    const tb = tagB ? tagB + s.slice(st, gt) : s.slice(st, gt)
    tagB = ''
    mode = M_IN
    if (/^(?:https?:\/\/|mailto:)[^\s<>]+$/.test(tb)) emitSelf(21, 1, tb, tb)
    else if (/^(?:[!?]|\/?[a-z][\w-]*(?:\s|\/|$))/i.test(tb)) emitSelf(32, 0, undefined, `<${tb}>`)
    else plain(`<${tb}>`)
    return gt + 1
  }

  function wAuto(s: string, st: number): number {
    let i = st
    while (i < s.length) {
      const c = s.charCodeAt(i)
      if (c <= 32 || c === 60 || c === 62 || c === 34 || c === 39) {
        if (i > st) uBuf += s.slice(st, i)
        endAuto()
        return i
      }
      i++
    }
    if (i > st && uBuf.length < 2048) uBuf += st === 0 ? s : s.slice(st)
    if (uBuf.length >= 2048) {
      h.text(uBuf)
      uBuf = ''
      mode = M_IN
    }
    return s.length
  }

  function wInline(s: string, st: number, absBase = -1): number {
    const n = s.length
    let i = st
    while (i < n) {
      if (pend) {
        const d = pend
        const c = s.charCodeAt(i)
        if (
          (d === D_STAR && c === 42) ||
          (d === D_UNDER && c === 95) ||
          (d === D_TILDE && c === 126) ||
          (d === D_TICK && c === 96)
        ) {
          pCnt++
          i++
          continue
        }
        if (d === D_ESC && c === 10 && onBlock !== undefined && absBase >= 0) {
          closeAt = absBase + i + 1
        }
        flushPend(c)
        if (d === D_ESC && (c === 10 || isPunct(c))) {
          if (c === 10) {
            mode = M_LINE
            return i + 1
          }
          i++
          continue
        }
        if (d === D_BANG && c === 91) {
          i++
          continue
        }
        if (d === D_RBRK && c === 40 && mode === M_URL) return i + 1
        if (mode !== M_IN) return i
      }
      if (uPre > 0) {
        const c = s.charCodeAt(i)
        if (uPre === 4 && c === 58) uPre = 6
        else if (uPre === 5 && c === 58) uPre = 8
        else if ((uPre === 7 || uPre === 9) && c === 47) {
          uBuf = uPre === 7 ? 'http://' : 'https://'
          uPre = 0
          mode = M_AUTO
          return i + 1
        } else if (uPre < 5 && c === 'https'.charCodeAt(uPre)) uPre++
        else if ((uPre === 6 || uPre === 8) && c === 47) uPre++
        else {
          flushUrl()
          continue
        }
        i++
        continue
      }
      const rs = i
      while (i < n) {
        const c = s.charCodeAt(i)
        if (c < 128 && IS[c] === 1) break
        i++
      }
      if (i > rs) {
        if (i === n) {
          const last = s.charCodeAt(n - 1)
          if (last === 104 || last === 116 || last === 112 || last === 115) {
            const p = matchHttp(s, rs, n, pw, false)
            if (p) {
              if (n - p > rs) plain(s.slice(rs, n - p))
              uPre = p
              return n
            }
          }
          plain(rs === 0 ? s : s.slice(rs))
          return n
        }
        if (s.charCodeAt(i) === 58) {
          const hl = matchHttp(s, rs, i, pw, true)
          if (hl) {
            if (i - hl > rs) plain(s.slice(rs, i - hl))
            uPre = hl === 5 ? 8 : 6
            i++
            continue
          }
          plain(rs === 0 && i + 1 === n ? s : s.slice(rs, i + 1))
          i++
          continue
        }
        plain(s.slice(rs, i))
      }
      if (i >= n) return n
      const c = s.charCodeAt(i)
      if (c === 10) {
        if (lk === L_BLK && stk[lp]! >= 3 && stk[lp]! <= 8) {
          if (onBlock !== undefined && absBase >= 0) closeAt = absBase + i + 1
          closeLeaf()
        } else h.text('\n')
        pw = false
        mode = M_LINE
        return i + 1
      }
      if (c === 13) {
        i++
        continue
      }
      if (c === 42 || c === 95 || c === 126 || c === 96) {
        let j = i + 1
        while (j < n && s.charCodeAt(j) === c) j++
        const d = c === 42 ? D_STAR : c === 95 ? D_UNDER : c === 126 ? D_TILDE : D_TICK
        if (j === n) {
          pend = d
          pCnt = j - i
          return n
        }
        applyDel(d, j - i, s.charCodeAt(j))
        if (d === D_TICK) return j
        i = j
        continue
      }
      if (c === 92) {
        if (i + 1 === n) {
          pend = D_ESC
          return n
        }
        const nx = s.charCodeAt(i + 1)
        if (nx === 10) {
          emitSelf(23)
          if (lk === L_BLK && stk[lp]! >= 3 && stk[lp]! <= 8) {
            if (onBlock !== undefined && absBase >= 0) closeAt = absBase + i + 2
            closeLeaf()
          }
          pw = false
          mode = M_LINE
          return i + 2
        }
        plain(isPunct(nx) ? s[i + 1]! : '\\')
        i += isPunct(nx) ? 2 : 1
        continue
      }
      if (c === 33) {
        if (i + 1 === n) {
          pend = D_BANG
          return n
        }
        if (s.charCodeAt(i + 1) === 91) {
          openIn(22, D_IMG)
          i += 2
          continue
        }
        plain('!')
        i++
        continue
      }
      if (c === 91) {
        openIn(20, D_LINK)
        i++
        continue
      }
      if (c === 93) {
        if (isp > 0) {
          const d = isp <= 32 ? m[128 + isp - 1]! : ovI![(isp - 33) * 3 + 1]!
          if (d === D_LINK || d === D_IMG) {
            if (i + 1 === n) {
              pend = D_RBRK
              return n
            }
            if (s.charCodeAt(i + 1) === 40) {
              uImg = d === D_IMG
              uBuf = ''
              uPar = 0
              mode = M_URL
              return i + 2
            }
            const k = --isp
            closeTo(k < 32 ? p16[64 + k]! : ovI![(k - 32) * 3 + 2]!)
            i++
            continue
          }
        }
        plain(']')
        i++
        continue
      }
      if (c === 60) {
        tagB = ''
        mode = M_TAG
        return i + 1
      }
      if (c === 36) {
        if (i + 1 < n && s.charCodeAt(i + 1) === 36) {
          plain('$$')
          i += 2
          continue
        }
        openIn(30, 0)
        mode = M_MATH
        return i + 1
      }
      plain(s[i++]!)
    }
    return i
  }

  function wRaw(s: string, st: number, md: number, absBase = 0): number {
    const n = s.length
    let i = st
    while (i < n) {
      const nl = s.indexOf('\n', i)
      if (rawBody) {
        h.text(nl === -1 ? (i === 0 ? s : s.slice(i)) : s.slice(i, nl + 1))
        if (nl === -1) return n
        rawBody = false
        i = nl + 1
        continue
      }
      const candStart = onBlock !== undefined ? (rBuf ? rBufStart : absBase + i) : 0
      const cand = rBuf
        ? rBuf + s.slice(i, nl === -1 ? n : nl)
        : i === 0 && nl === -1
          ? s
          : s.slice(i, nl === -1 ? n : nl)
      const cn = cand.length
      if (md === M_IND) {
        scanInd(cand, 0, indStrip)
        const blank = indPos === cn || (indPos === cn - 1 && cand.charCodeAt(indPos) === 13)
        if (indCol >= indStrip || blank) {
          if (nl === -1 && blank && indCol < indStrip) {
            if (!rBuf && onBlock !== undefined) rBufStart = candStart
            rBuf = cand
            return n
          }
          h.text(
            indCol >= indStrip
              ? nl === -1
                ? cand.slice(indPos)
                : `${cand.slice(indPos)}\n`
              : '\n',
          )
          rBuf = ''
          if (nl === -1) {
            rawBody = true
            return n
          }
          i = nl + 1
          continue
        }
        if (nl === -1) {
          if (!rBuf && onBlock !== undefined) rBufStart = candStart
          rBuf = cand
          return n
        }
        rBuf = ''
        if (onBlock !== undefined) closeAt = candStart
        closeLeaf()
        mode = M_LINE
        procLine(cand, true, candStart, candStart + cn + 1)
        return nl + 1
      }
      let k = 0
      if (md === M_HTML_B) {
        while (k < cn && isSp(cand.charCodeAt(k))) k++
        if (k === cn || (k === cn - 1 && cand.charCodeAt(k) === 13)) {
          if (nl === -1) {
            if (!rBuf && onBlock !== undefined) rBufStart = candStart
            rBuf = cand
            return n
          }
          rBuf = ''
          if (onBlock !== undefined) closeAt = candStart
          closeLeaf()
          afterBlk = true
          mode = M_LINE
          return nl + 1
        }
      } else {
        const mc = md === M_FENCE ? fCh : 36
        while (k < cn && k < 3 && cand.charCodeAt(k) === 32) k++
        let f = k
        while (f < cn && cand.charCodeAt(f) === mc) f++
        let t = f
        while (t < cn && isSp(cand.charCodeAt(t))) t++
        const ok = t === cn || (t === cn - 1 && cand.charCodeAt(t) === 13)
        if (nl === -1) {
          if ((k === cn || (cand.charCodeAt(k) === mc && ok)) && (md === M_FENCE || f - k <= 2)) {
            if (!rBuf && onBlock !== undefined) rBufStart = candStart
            rBuf = cand
            return n
          }
        } else if (f > k && (md === M_FENCE ? f - k >= fLen : f - k === 2) && ok) {
          rBuf = ''
          if (onBlock !== undefined) closeAt = candStart + cn + 1
          closeLeaf()
          mode = M_LINE
          return nl + 1
        }
      }
      h.text(nl === -1 ? cand : `${cand}\n`)
      rBuf = ''
      if (nl === -1) {
        rawBody = true
        return n
      }
      i = nl + 1
    }
    return i
  }

  function feed(chunk: string, base: number, lineEndOverride?: number): void {
    const n = chunk.length
    let i = 0
    while (i < n) {
      if (mode === M_IN) i = wInline(chunk, i, base)
      else if (mode >= M_FENCE && mode <= M_HTML_B) i = wRaw(chunk, i, mode, base)
      else if (mode === M_LINE) {
        if (!lBuf) {
          const c = chunk.charCodeAt(i)
          if (c === 10) {
            if (onBlock !== undefined) {
              closeAt = base + i
              openAt = base + i
            }
            closeTbls()
            closeLeaf()
            afterBlk = true
            i++
            continue
          }
          if (c >= 128 || BS[c] === 0) {
            if (onBlock !== undefined) {
              closeAt = base + i
              openAt = base + i
            }
            if (bc > 0) {
              closeTbls()
              closeBq(0)
              if (afterBlk) closeLists(0)
            }
            afterBlk = false
            ensureLeaf()
            mode = M_IN
            i = wInline(chunk, i, base)
            continue
          }
        }
        const nl = chunk.indexOf('\n', i)
        if (nl === -1) {
          if (!lBuf && onBlock !== undefined) lBufStart = base + i
          lBuf += i === 0 ? chunk : chunk.slice(i)
          const c0 = lBuf.charCodeAt(0)
          if (lBuf.length > 64 && ((c0 !== 124 && c0 !== 62) || lBuf.length > 4096)) {
            const p = lBuf
            lBuf = ''
            procLine(p, false, lBufStart, lBufStart + p.length)
          }
          return
        }
        const lineStart = lBuf ? lBufStart : base + i
        const lineEnd = lBuf || lineEndOverride === undefined ? base + nl + 1 : lineEndOverride
        const line = lBuf ? lBuf + chunk.slice(i, nl) : chunk.slice(i, nl)
        lBuf = ''
        i = nl + 1
        procLine(line, true, lineStart, lineEnd)
      } else if (mode === M_TROW) i = wTRow(chunk, i)
      else if (mode === M_TSEP) {
        const nl = chunk.indexOf('\n', i)
        if (onBlock !== undefined) {
          if (!tSep) tSepStart = base + i
          tSepEnd = nl === -1 ? base + n : base + nl + 1
        }
        if (nl === -1) {
          tSep += i === 0 ? chunk : chunk.slice(i)
          if (tSep.length > 4096) {
            const hd = tHead
            const sp2 = tSep
            tHead = tSep = ''
            mode = M_IN
            if (onBlock !== undefined) openAt = tHeadStart
            ensureLeaf()
            consumeIn(hd)
            h.text('\n')
            driveIn(sp2, 0)
          }
          return
        }
        tSep += chunk.slice(i, nl)
        i = nl + 1
        emitTblHead()
      } else if (mode === M_TASK) i = wTask(chunk, i)
      else {
        i =
          mode === M_CODE
            ? wCode(chunk, i, base)
            : mode === M_MATH
              ? wMath(chunk, i)
              : mode === M_URL
                ? wUrl(chunk, i)
                : mode === M_TAG
                  ? wTag(chunk, i)
                  : wAuto(chunk, i)
        if (inTRow && mode === M_IN) mode = M_TROW
      }
    }
  }

  function write(chunk: string): void {
    const n = chunk.length
    if (!n) return
    const base = totalInput
    if (onBlock !== undefined) totalInput += n
    feed(chunk, base)
  }

  function reset(): void {
    sp = bc = isp = tCols = tCol = fCh = fLen = cTicks = cMatch = indStrip = pCnt = uPre = uPar = 0
    doc = afterBlk = pw = rawBody = cNl = uImg = cellOn = inTRow = false
    totalInput = openAt = closeAt = 0
    lBufStart = rBufStart = tHeadStart = tHeadEnd = tSepStart = tSepEnd = 0
    mode = M_LINE
    lk = L_NONE
    lp = 0
    cellTok = 28
    pend = D_NONE
    lBuf = rBuf = tHead = tSep = tagB = uBuf = tkB = ''
    ovB = ovI = undefined
  }

  function end(): void {
    if (mode === M_LINE && lBuf) {
      const l = lBuf
      lBuf = ''
      procLine(l, false, lBufStart, totalInput)
    }
    while (mode === M_TSEP && (tHead || tSep)) emitTblHead()
    if (mode === M_TASK && tkB) {
      const t = tkB
      tkB = ''
      mode = M_IN
      if (t.length === 3 && t.charCodeAt(2) === 93)
        emitSelf(13, 4, t.charCodeAt(1) !== 32 ? 'true' : 'false')
      else driveIn(t, 0)
    } else if (mode >= M_FENCE && mode <= M_HTML_B && rBuf) {
      const c = rBuf
      rBuf = ''
      const tr = c.trim()
      const cf =
        mode === M_FENCE &&
        tr.length >= fLen &&
        tr.charCodeAt(0) === fCh &&
        tr.replaceAll(String.fromCharCode(fCh), '').length === 0
      if (!cf && !(mode === M_MATH_B && tr === '$$')) h.text(c)
    } else if (mode === M_TAG && tagB) {
      plain(`<${tagB}`)
      tagB = ''
    } else if (mode === M_AUTO) endAuto()
    else if (mode === M_URL) {
      uBuf = ''
      if (isp > 0) closeTo(iP(--isp))
    }
    if (pend) flushPend(-1)
    flushUrl()
    if (cMatch > 0 && cMatch !== cTicks) h.text('`'.repeat(cMatch))
    if (onBlock !== undefined) closeAt = totalInput
    closeTo(0)
    reset()
  }

  return { write, end, reset }
}
