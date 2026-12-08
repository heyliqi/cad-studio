package converter

import (
	"bytes"
	"compress/flate"
	"compress/zlib"
	"encoding/hex"
	"fmt"
	"io"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
)

const (
	pdfPtToMm            = 25.4 / 72.0
	maxDecompressedBytes = 48 * 1024 * 1024
)

var (
	indirectObjHeaderRe = regexp.MustCompile(`(?m)(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b`)
	refPairRe           = regexp.MustCompile(`(\d+)\s+\d+\s+R\b`)
	propPairRe          = regexp.MustCompile(`/([A-Za-z0-9_.\-]+)\s+(\d+)\s+\d+\s+R\b`)
	mediaBoxRe          = regexp.MustCompile(`/MediaBox\s*\[\s*([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s*\]`)
	userUnitRe          = regexp.MustCompile(`/UserUnit\s+([0-9.]+)`)
	intDictFieldRe      = func(key string) *regexp.Regexp {
		return regexp.MustCompile(`/` + key + `\s+(\d+)`)
	}
	unsafeLayerCharRe = regexp.MustCompile(`[^a-zA-Z0-9_\-\p{Han}]+`)
)

type pdfRawObject struct {
	num        int
	dictText   string
	streamData []byte
	hasStream  bool
}

type pdfPoint struct {
	x float64
	y float64
}

type pdfVectorPath struct {
	layer  string
	points []pdfPoint
	closed bool
	rgb    [3]float64
}

type pdfTextItem struct {
	layer   string
	x       float64
	y       float64
	height  float64
	rotDeg  float64
	content string
}

type pdfGState struct {
	ctm       [6]float64
	strokeRGB [3]float64
	fillRGB   [3]float64
	lineWidth float64
	fontName  string
	fontSize  float64
}

type pdfFontCMap struct {
	byteWidth int
	glyphs    map[uint32]string
}

type pdfResolvedPage struct {
	obj             *pdfRawObject
	inheritedBox    [4]float64
	hasInheritedBox bool
	inheritedRes    string
}

func mulAffine(m1, m2 [6]float64) [6]float64 {
	// Standard PDF row-vector matrix concatenation: M' = m1 * m2
	return [6]float64{
		m1[0]*m2[0] + m1[1]*m2[2],
		m1[0]*m2[1] + m1[1]*m2[3],
		m1[2]*m2[0] + m1[3]*m2[2],
		m1[2]*m2[1] + m1[3]*m2[3],
		m1[4]*m2[0] + m1[5]*m2[2] + m2[4],
		m1[4]*m2[1] + m1[5]*m2[3] + m2[5],
	}
}

func applyAffine(m [6]float64, x, y float64) pdfPoint {
	return pdfPoint{
		x: m[0]*x + m[2]*y + m[4],
		y: m[1]*x + m[3]*y + m[5],
	}
}

// InspectAndConvertVectorPDF performs clean-room pure-Go PDF vector stream parsing
// and generates a specification-compliant AutoCAD AC1015 (R2000) UTF-8 ASCII DXF.
// If the PDF is encrypted or contains only scanned raster images without vector geometry,
// it honestly refuses to fabricate coordinates and returns dxfBytes == nil.
func InspectAndConvertVectorPDF(raw []byte, drawingScale float64) (*domain.PdfPreprocessInspection, []byte, error) {
	if drawingScale <= 0 || math.IsNaN(drawingScale) || math.IsInf(drawingScale, 0) {
		drawingScale = 100.0
	}
	if drawingScale > 10000 {
		drawingScale = 10000
	}

	headLimit := len(raw)
	if headLimit > 1024 {
		headLimit = 1024
	}
	idxMagic := bytes.Index(raw[:headLimit], []byte("%PDF-"))
	if idxMagic < 0 {
		return &domain.PdfPreprocessInspection{
			IsPdf:        false,
			DrawingScale: drawingScale,
			Note:         "文件头未包含标准 %PDF- 签名。",
		}, nil, fmt.Errorf("not a valid PDF file")
	}

	pdfVer := "1.4"
	if idxMagic+8 <= len(raw) {
		pdfVer = strings.TrimSpace(string(raw[idxMagic+5 : idxMagic+8]))
	}

	objects := scanIndirectObjects(raw)
	if hasEncryptionObject(raw, objects) {
		return &domain.PdfPreprocessInspection{
			IsPdf:        true,
			PdfVersion:   pdfVer,
			IsEncrypted:  true,
			IsVectorReady: false,
			DrawingScale: drawingScale,
			Note:         "检测到加密保护的 PDF 文件（含 /Encrypt 字典），无法在离线无密钥模式下解析矢量路径。",
		}, nil, nil
	}

	expandCompressedObjectStreams(objects)

	ocgNames := map[int]string{}
	fallbackPageNums := []int{}
	defaultMediaBox := [4]float64{0, 0, 841.89, 595.28} // Default A3 landscape in pt
	fallbackParentBox := defaultMediaBox
	fallbackParentRes := ""
	imageCount := 0

	objKeys := make([]int, 0, len(objects))
	for k := range objects {
		objKeys = append(objKeys, k)
	}
	sort.Ints(objKeys)

	for _, num := range objKeys {
		obj := objects[num]
		dt := obj.dictText
		if strings.Contains(dt, "/Subtype") && strings.Contains(dt, "/Image") {
			imageCount++
		}
		if strings.Contains(dt, "/Type") && strings.Contains(dt, "/OCG") {
			if name := extractPdfDictStringField(dt, "Name"); name != "" {
				ocgNames[num] = sanitizeLayerName(name)
			}
		}
		if isPagesNodeDict(dt) {
			if mb, ok := parseMediaBox(dt); ok {
				fallbackParentBox = mb
			}
			if strings.Contains(dt, "/Resources") {
				fallbackParentRes = resolveResourcesDictText(dt, objects)
			}
		}
		if isPageObjectDict(dt) {
			fallbackPageNums = append(fallbackPageNums, num)
		}
	}

	resolvedPages := resolveOrderedPagesFromCatalog(objects)
	if len(resolvedPages) == 0 {
		for _, pnum := range fallbackPageNums {
			resolvedPages = append(resolvedPages, pdfResolvedPage{
				obj:             objects[pnum],
				inheritedBox:    fallbackParentBox,
				hasInheritedBox: true,
				inheritedRes:    fallbackParentRes,
			})
		}
	}

	pageCount := len(resolvedPages)
	if pageCount == 0 {
		return &domain.PdfPreprocessInspection{
			IsPdf:        true,
			PdfVersion:   pdfVer,
			PageCount:    0,
			ImageCount:   imageCount,
			IsVectorReady: false,
			DrawingScale: drawingScale,
			Note:         "未在 PDF 中找到有效的 /Page 页面对象。",
		}, nil, nil
	}

	activePage := resolvedPages[0]
	// If page 1 is purely a cover/raster page without vector streams in a multi-page CAD set, prefer the first page with content streams
	for _, cand := range resolvedPages {
		if len(collectPageContentStreams(cand.obj.dictText, objects)) > 0 {
			activePage = cand
			break
		}
	}

	firstPage := activePage.obj
	mediaBox := defaultMediaBox
	if activePage.hasInheritedBox {
		mediaBox = activePage.inheritedBox
	}
	if mb, ok := parseMediaBox(firstPage.dictText); ok {
		mediaBox = mb
	}
	userUnit := 1.0
	if m := userUnitRe.FindStringSubmatch(firstPage.dictText); len(m) == 2 {
		if u, err := strconv.ParseFloat(m[1], 64); err == nil && u > 0 {
			userUnit = u
		}
	}

	pageWidthPt := math.Abs(mediaBox[2] - mediaBox[0])
	pageHeightPt := math.Abs(mediaBox[3] - mediaBox[1])
	if pageWidthPt < 1 {
		pageWidthPt = 841.89
	}
	if pageHeightPt < 1 {
		pageHeightPt = 595.28
	}
	pageWidthMm := math.Round(pageWidthPt*pdfPtToMm*userUnit*100) / 100
	pageHeightMm := math.Round(pageHeightPt*pdfPtToMm*userUnit*100) / 100

	resText := resolveResourcesDictText(firstPage.dictText, objects)
	if activePage.inheritedRes != "" {
		resText = activePage.inheritedRes + "\n" + resText
	}

	propLayerMap := buildPropertyOCGMap(resText, objects, ocgNames)
	xobjMap := buildNamedRefMap(resText, "XObject", objects)
	fontMap := buildFontCMapTable(resText, objects)

	contentStreams := collectPageContentStreams(firstPage.dictText, objects)
	var combined bytes.Buffer
	for _, s := range contentStreams {
		combined.Write(s)
		combined.WriteByte('\n')
	}

	ext := &pdfVectorExtractor{
		objects:      objects,
		ocgNames:     ocgNames,
		mediaBoxArea: pageWidthPt * pageHeightPt,
		ptToModelMm:  pdfPtToMm * userUnit * drawingScale,
		originXPt:    mediaBox[0],
		originYPt:    mediaBox[1],
		layerSet:     map[string]int{},
	}
	initialState := pdfGState{
		ctm:       [6]float64{1, 0, 0, 1, 0, 0},
		strokeRGB: [3]float64{0.85, 0.88, 0.92},
		fillRGB:   [3]float64{0.85, 0.88, 0.92},
		lineWidth: 1.0,
		fontSize:  10.0,
	}
	ext.executeStream(combined.Bytes(), initialState, propLayerMap, xobjMap, fontMap, 0)

	detectedLayers := make([]string, 0, len(ext.layerSet))
	for l := range ext.layerSet {
		detectedLayers = append(detectedLayers, l)
	}
	sort.Strings(detectedLayers)

	if len(ext.paths) == 0 && len(ext.texts) == 0 {
		note := fmt.Sprintf("检测到扫描位图或无矢量内容 PDF（共 %d 页，0 条矢量几何路径，%d 幅嵌入栅格图像）。系统严格遵守工程真实性原则，拒绝伪造矢量 CAD 坐标；请上传原生 CAD 导出的矢量 PDF 或 DXF 图纸。", pageCount, imageCount)
		return &domain.PdfPreprocessInspection{
			IsPdf:           true,
			PdfVersion:      pdfVer,
			PageCount:       pageCount,
			IsEncrypted:     false,
			IsVectorReady:   false,
			VectorPathCount: 0,
			TextCount:       0,
			ImageCount:      imageCount,
			DetectedLayers:  detectedLayers,
			PageWidthMm:     pageWidthMm,
			PageHeightMm:    pageHeightMm,
			DrawingScale:    drawingScale,
			Note:            note,
		}, nil, nil
	}

	dxfStr := serializeExtractedPdfToDxf(ext.paths, ext.texts, ext.layerSet)
	info := &domain.PdfPreprocessInspection{
		IsPdf:           true,
		PdfVersion:      pdfVer,
		PageCount:       pageCount,
		IsEncrypted:     false,
		IsVectorReady:   true,
		VectorPathCount: len(ext.paths),
		TextCount:       len(ext.texts),
		ImageCount:      imageCount,
		DetectedLayers:  detectedLayers,
		PageWidthMm:     pageWidthMm,
		PageHeightMm:    pageHeightMm,
		DrawingScale:    drawingScale,
		Note:            fmt.Sprintf("已从第 1/%d 页确定性提取 %d 条矢量路径、%d 条工程文本与 %d 个图层（图面尺寸 %.1f×%.1f mm，当前预处理比例 1:%.0f），原始 PDF 保持只读不可变。", pageCount, len(ext.paths), len(ext.texts), len(detectedLayers), pageWidthMm, pageHeightMm, drawingScale),
	}
	return info, []byte(dxfStr), nil
}

func scanIndirectObjects(raw []byte) map[int]*pdfRawObject {
	out := map[int]*pdfRawObject{}
	matches := indirectObjHeaderRe.FindAllSubmatchIndex(raw, -1)
	for i, loc := range matches {
		numBytes := raw[loc[2]:loc[3]]
		num, err := strconv.Atoi(string(numBytes))
		if err != nil || num <= 0 {
			continue
		}
		bodyStart := loc[1]
		limitEnd := len(raw)
		if i+1 < len(matches) {
			limitEnd = matches[i+1][0]
		}
		chunk := raw[bodyStart:limitEnd]

		streamIdx := findStreamKeyword(chunk)
		if streamIdx >= 0 {
			dictPart := string(chunk[:streamIdx])
			dataStart := streamIdx + len("stream")
			for dataStart < len(chunk) && (chunk[dataStart] == ' ' || chunk[dataStart] == '\t') {
				dataStart++
			}
			if dataStart < len(chunk) && chunk[dataStart] == '\r' {
				dataStart++
			}
			if dataStart < len(chunk) && chunk[dataStart] == '\n' {
				dataStart++
			}
			endStreamIdx := bytes.Index(chunk[dataStart:], []byte("endstream"))
			var streamPayload []byte
			if endStreamIdx >= 0 {
				streamPayload = bytes.TrimRight(chunk[dataStart:dataStart+endStreamIdx], "\r\n")
			}
			decoded := decodePdfStream(dictPart, streamPayload)
			out[num] = &pdfRawObject{
				num:        num,
				dictText:   dictPart,
				streamData: decoded,
				hasStream:  true,
			}
		} else {
			endObjIdx := bytes.Index(chunk, []byte("endobj"))
			if endObjIdx >= 0 {
				chunk = chunk[:endObjIdx]
			}
			out[num] = &pdfRawObject{
				num:      num,
				dictText: string(chunk),
			}
		}
	}
	return out
}

func findStreamKeyword(b []byte) int {
	searchFrom := 0
	for {
		idx := bytes.Index(b[searchFrom:], []byte("stream"))
		if idx < 0 {
			return -1
		}
		pos := searchFrom + idx
		// Ensure it is not "endstream" or "/ObjStm"
		if pos >= 3 && string(b[pos-3:pos]) == "end" {
			searchFrom = pos + 6
			continue
		}
		after := pos + 6
		for after < len(b) && (b[after] == ' ' || b[after] == '\t') {
			after++
		}
		if after < len(b) && (b[after] == '\r' || b[after] == '\n') {
			return pos
		}
		searchFrom = pos + 6
	}
}

func decodePdfStream(dict string, raw []byte) []byte {
	if len(raw) == 0 {
		return nil
	}
	if !strings.Contains(dict, "/FlateDecode") {
		return raw
	}
	var out []byte
	zr, err := zlib.NewReader(bytes.NewReader(raw))
	if err == nil {
		out, _ = io.ReadAll(io.LimitReader(zr, maxDecompressedBytes))
		_ = zr.Close()
	}
	if len(out) == 0 {
		fr := flate.NewReader(bytes.NewReader(raw))
		out, _ = io.ReadAll(io.LimitReader(fr, maxDecompressedBytes))
		_ = fr.Close()
	}
	if len(out) == 0 {
		return nil
	}

	// Handle PNG row predictor (/Predictor 10..15) used by PDF 1.5+ XRef/ObjStm/streams
	if pred := extractIntField(dict, "Predictor"); pred >= 10 && pred <= 15 {
		cols := extractIntField(dict, "Columns")
		if cols <= 0 {
			cols = 1
		}
		out = unfilterPngPredictor(out, cols)
	}
	return out
}

func unfilterPngPredictor(data []byte, cols int) []byte {
	stride := cols + 1
	if stride <= 1 || len(data) < stride {
		return data
	}
	rows := len(data) / stride
	res := make([]byte, 0, rows*cols)
	prevRow := make([]byte, cols)
	curRow := make([]byte, cols)
	for r := 0; r < rows; r++ {
		filterType := data[r*stride]
		rowBytes := data[r*stride+1 : (r+1)*stride]
		switch filterType {
		case 0: // None
			copy(curRow, rowBytes)
		case 1: // Sub
			for i := 0; i < cols; i++ {
				left := byte(0)
				if i > 0 {
					left = curRow[i-1]
				}
				curRow[i] = rowBytes[i] + left
			}
		case 2: // Up
			for i := 0; i < cols; i++ {
				curRow[i] = rowBytes[i] + prevRow[i]
			}
		case 3: // Average (ISO 32000-1 / RFC 2083)
			for i := 0; i < cols; i++ {
				left := 0
				if i > 0 {
					left = int(curRow[i-1])
				}
				up := int(prevRow[i])
				curRow[i] = rowBytes[i] + byte((left+up)/2)
			}
		case 4: // Paeth (ISO 32000-1 / RFC 2083)
			for i := 0; i < cols; i++ {
				left := 0
				upLeft := 0
				if i > 0 {
					left = int(curRow[i-1])
					upLeft = int(prevRow[i-1])
				}
				up := int(prevRow[i])
				curRow[i] = rowBytes[i] + paethPredictor(left, up, upLeft)
			}
		default:
			copy(curRow, rowBytes)
		}
		res = append(res, curRow...)
		copy(prevRow, curRow)
	}
	return res
}

func paethPredictor(a, b, c int) byte {
	p := a + b - c
	pa := p - a
	if pa < 0 {
		pa = -pa
	}
	pb := p - b
	if pb < 0 {
		pb = -pb
	}
	pc := p - c
	if pc < 0 {
		pc = -pc
	}
	if pa <= pb && pa <= pc {
		return byte(a)
	}
	if pb <= pc {
		return byte(b)
	}
	return byte(c)
}

func expandCompressedObjectStreams(objects map[int]*pdfRawObject) {
	keys := make([]int, 0, len(objects))
	for k := range objects {
		keys = append(keys, k)
	}
	for _, k := range keys {
		obj := objects[k]
		if !obj.hasStream || len(obj.streamData) == 0 || !strings.Contains(obj.dictText, "/ObjStm") {
			continue
		}
		nCount := extractIntField(obj.dictText, "N")
		firstOff := extractIntField(obj.dictText, "First")
		if nCount <= 0 || firstOff <= 0 || firstOff >= len(obj.streamData) {
			continue
		}
		headerFields := strings.Fields(string(obj.streamData[:firstOff]))
		if len(headerFields) < nCount*2 {
			continue
		}
		type entry struct {
			num int
			off int
		}
		entries := make([]entry, 0, nCount)
		for i := 0; i < nCount; i++ {
			onum, e1 := strconv.Atoi(headerFields[i*2])
			ooff, e2 := strconv.Atoi(headerFields[i*2+1])
			if e1 == nil && e2 == nil && onum > 0 && firstOff+ooff < len(obj.streamData) {
				entries = append(entries, entry{num: onum, off: firstOff + ooff})
			}
		}
		for i, ent := range entries {
			if _, exists := objects[ent.num]; exists {
				continue
			}
			end := len(obj.streamData)
			if i+1 < len(entries) && entries[i+1].off > ent.off && entries[i+1].off <= len(obj.streamData) {
				end = entries[i+1].off
			}
			objects[ent.num] = &pdfRawObject{
				num:      ent.num,
				dictText: string(obj.streamData[ent.off:end]),
			}
		}
	}
}

func hasEncryptionObject(raw []byte, objects map[int]*pdfRawObject) bool {
	tailStart := 0
	if len(raw) > 4096 {
		tailStart = len(raw) - 4096
	}
	if bytes.Contains(raw[tailStart:], []byte("/Encrypt")) {
		return true
	}
	for _, o := range objects {
		if strings.Contains(o.dictText, "/Encrypt ") || strings.Contains(o.dictText, "/Encrypt<<") {
			return true
		}
	}
	return false
}

func isPagesNodeDict(dt string) bool {
	idx := strings.Index(dt, "/Type")
	if idx < 0 {
		return false
	}
	rest := strings.TrimSpace(dt[idx+5:])
	if !strings.HasPrefix(rest, "/Pages") {
		return false
	}
	after := rest[6:]
	if len(after) == 0 {
		return true
	}
	ch := after[0]
	return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' || ch == '/' || ch == '>' || ch == '['
}

func resolveResourcesDictText(dt string, objects map[int]*pdfRawObject) string {
	resText := dt
	if resObjNum := extractSingleRef(dt, "Resources"); resObjNum > 0 {
		if ro, ok := objects[resObjNum]; ok {
			resText = dt + "\n" + ro.dictText
		}
	}
	return resText
}

func resolveOrderedPagesFromCatalog(objects map[int]*pdfRawObject) []pdfResolvedPage {
	rootPagesNum := 0
	keys := make([]int, 0, len(objects))
	for k := range objects {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	for _, k := range keys {
		dt := objects[k].dictText
		if strings.Contains(dt, "/Type") && strings.Contains(dt, "/Catalog") {
			if pnum := extractSingleRef(dt, "Pages"); pnum > 0 {
				rootPagesNum = pnum
				break
			}
		}
	}
	if rootPagesNum <= 0 {
		return nil
	}

	var out []pdfResolvedPage
	visited := map[int]bool{}
	var walk func(objNum int, inhBox [4]float64, hasBox bool, inhRes string)
	walk = func(objNum int, inhBox [4]float64, hasBox bool, inhRes string) {
		if objNum <= 0 || visited[objNum] || len(visited) > 2048 {
			return
		}
		visited[objNum] = true
		obj, ok := objects[objNum]
		if !ok {
			return
		}
		dt := obj.dictText
		curBox := inhBox
		curHasBox := hasBox
		if mb, ok2 := parseMediaBox(dt); ok2 {
			curBox = mb
			curHasBox = true
		}
		curRes := inhRes
		if strings.Contains(dt, "/Resources") {
			rText := resolveResourcesDictText(dt, objects)
			if curRes != "" {
				curRes = curRes + "\n" + rText
			} else {
				curRes = rText
			}
		}
		if isPageObjectDict(dt) {
			out = append(out, pdfResolvedPage{
				obj:             obj,
				inheritedBox:    curBox,
				hasInheritedBox: curHasBox,
				inheritedRes:    curRes,
			})
			return
		}
		kidsIdx := strings.Index(dt, "/Kids")
		if kidsIdx < 0 {
			return
		}
		rest := strings.TrimSpace(dt[kidsIdx+len("/Kids"):])
		var arrText string
		if strings.HasPrefix(rest, "[") {
			end := strings.IndexByte(rest, ']')
			if end > 0 {
				arrText = rest[:end]
			} else {
				arrText = rest
			}
		} else if kRef := extractLeadingRef(rest); kRef > 0 {
			if ko, ok3 := objects[kRef]; ok3 {
				arrText = ko.dictText
			}
		}
		for _, m := range refPairRe.FindAllStringSubmatch(arrText, -1) {
			childNum, _ := strconv.Atoi(m[1])
			if childNum > 0 {
				walk(childNum, curBox, curHasBox, curRes)
			}
		}
	}
	walk(rootPagesNum, [4]float64{}, false, "")
	return out
}

func isPageObjectDict(dt string) bool {
	// Match /Type /Page (or /Type/Page) but NOT /Type /Pages
	idx := strings.Index(dt, "/Type")
	if idx < 0 {
		return false
	}
	rest := strings.TrimSpace(dt[idx+5:])
	if !strings.HasPrefix(rest, "/Page") {
		return false
	}
	after := rest[5:]
	if len(after) == 0 {
		return true
	}
	ch := after[0]
	return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' || ch == '/' || ch == '>' || ch == '['
}

func parseMediaBox(dt string) ([4]float64, bool) {
	m := mediaBoxRe.FindStringSubmatch(dt)
	if len(m) != 5 {
		return [4]float64{}, false
	}
	var out [4]float64
	for i := 0; i < 4; i++ {
		v, err := strconv.ParseFloat(m[i+1], 64)
		if err != nil {
			return [4]float64{}, false
		}
		out[i] = v
	}
	return out, true
}

func extractIntField(dt, key string) int {
	m := intDictFieldRe(key).FindStringSubmatch(dt)
	if len(m) == 2 {
		v, _ := strconv.Atoi(m[1])
		return v
	}
	return 0
}

func extractSingleRef(dt, key string) int {
	idx := strings.Index(dt, "/"+key)
	if idx < 0 {
		return 0
	}
	rest := strings.TrimSpace(dt[idx+len(key)+1:])
	if strings.HasPrefix(rest, "<<") || strings.HasPrefix(rest, "[") {
		return 0
	}
	m := refPairRe.FindStringSubmatch(rest)
	if len(m) == 2 {
		if len(rest) > 24 && strings.Index(rest, m[0]) > 12 {
			return 0
		}
		v, _ := strconv.Atoi(m[1])
		return v
	}
	return 0
}

func extractPdfDictStringField(dt, key string) string {
	idx := strings.Index(dt, "/"+key)
	if idx < 0 {
		return ""
	}
	rest := strings.TrimSpace(dt[idx+len(key)+1:])
	if len(rest) == 0 {
		return ""
	}
	if rest[0] == '(' {
		lit, _ := readPdfLiteralString([]byte(rest), 0)
		return decodePdfTextBytes(lit)
	}
	if rest[0] == '<' && (len(rest) < 2 || rest[1] != '<') {
		hx, _ := readPdfHexString([]byte(rest), 0)
		return decodePdfTextBytes(hx)
	}
	return ""
}

func buildNamedRefMap(resText, dictKey string, objects map[int]*pdfRawObject) map[string]int {
	out := map[string]int{}
	idx := strings.Index(resText, "/"+dictKey)
	if idx < 0 {
		return out
	}
	rest := strings.TrimSpace(resText[idx+len(dictKey)+1:])
	var subDict string
	if strings.HasPrefix(rest, "<<") {
		end := findMatchingDoubleAngle(rest)
		if end > 2 {
			subDict = rest[2:end]
		}
	} else if refNum := extractLeadingRef(rest); refNum > 0 {
		if o, ok := objects[refNum]; ok {
			subDict = o.dictText
		}
	}
	for _, m := range propPairRe.FindAllStringSubmatch(subDict, -1) {
		num, _ := strconv.Atoi(m[2])
		if num > 0 {
			out[m[1]] = num
		}
	}
	return out
}

func buildPropertyOCGMap(resText string, objects map[int]*pdfRawObject, ocgNames map[int]string) map[string]string {
	refs := buildNamedRefMap(resText, "Properties", objects)
	out := map[string]string{}
	for tag, objNum := range refs {
		if name, ok := ocgNames[objNum]; ok {
			out[tag] = name
			continue
		}
		// Sometimes /Properties maps to an /OCMD dictionary referencing /OCGs N 0 R
		if o, ok := objects[objNum]; ok {
			if name := extractPdfDictStringField(o.dictText, "Name"); name != "" {
				out[tag] = sanitizeLayerName(name)
				continue
			}
			for _, rm := range refPairRe.FindAllStringSubmatch(o.dictText, -1) {
				rn, _ := strconv.Atoi(rm[1])
				if name, ok2 := ocgNames[rn]; ok2 {
					out[tag] = name
					break
				}
			}
		}
	}
	return out
}

func findMatchingDoubleAngle(s string) int {
	depth := 0
	for i := 0; i+1 < len(s); i++ {
		if s[i] == '<' && s[i+1] == '<' {
			depth++
			i++
		} else if s[i] == '>' && s[i+1] == '>' {
			depth--
			if depth == 0 {
				return i
			}
			i++
		}
	}
	return len(s)
}

func extractLeadingRef(s string) int {
	m := refPairRe.FindStringSubmatch(s)
	if len(m) == 2 && strings.Index(s, m[0]) == 0 {
		v, _ := strconv.Atoi(m[1])
		return v
	}
	return 0
}

func collectPageContentStreams(pageDict string, objects map[int]*pdfRawObject) [][]byte {
	idx := strings.Index(pageDict, "/Contents")
	if idx < 0 {
		return nil
	}
	rest := strings.TrimSpace(pageDict[idx+len("/Contents"):])
	var refNums []int
	if strings.HasPrefix(rest, "[") {
		end := strings.IndexByte(rest, ']')
		arr := rest
		if end > 0 {
			arr = rest[:end]
		}
		for _, m := range refPairRe.FindAllStringSubmatch(arr, -1) {
			n, _ := strconv.Atoi(m[1])
			if n > 0 {
				refNums = append(refNums, n)
			}
		}
	} else if n := extractLeadingRef(rest); n > 0 {
		refNums = append(refNums, n)
	}

	var streams [][]byte
	for _, n := range refNums {
		obj, ok := objects[n]
		if !ok {
			continue
		}
		if obj.hasStream && len(obj.streamData) > 0 {
			streams = append(streams, obj.streamData)
		} else if strings.Contains(obj.dictText, "R") {
			// Indirect array of stream object references
			for _, m := range refPairRe.FindAllStringSubmatch(obj.dictText, -1) {
				sn, _ := strconv.Atoi(m[1])
				if so, ok2 := objects[sn]; ok2 && so.hasStream && len(so.streamData) > 0 {
					streams = append(streams, so.streamData)
				}
			}
		}
	}
	return streams
}

// --- PDF Content Stream Tokenizer & Vector State Machine ---

type pdfTokenKind int

const (
	tokOp pdfTokenKind = iota
	tokNumber
	tokName
	tokString
	tokArray
	tokDict
)

type pdfToken struct {
	kind  pdfTokenKind
	str   string
	num   float64
	bytes []byte
	items []pdfToken
}

func tokenizePdfStream(src []byte) []pdfToken {
	var tokens []pdfToken
	i := 0
	n := len(src)

	isWS := func(b byte) bool {
		return b == 0 || b == '\t' || b == '\n' || b == '\f' || b == '\r' || b == ' '
	}
	isDelim := func(b byte) bool {
		return b == '(' || b == ')' || b == '<' || b == '>' || b == '[' || b == ']' || b == '{' || b == '}' || b == '/' || b == '%'
	}

	var readOne func() (pdfToken, bool)
	readOne = func() (pdfToken, bool) {
		for i < n {
			if isWS(src[i]) {
				i++
				continue
			}
			if src[i] == '%' {
				for i < n && src[i] != '\n' && src[i] != '\r' {
					i++
				}
				continue
			}
			break
		}
		if i >= n {
			return pdfToken{}, false
		}

		ch := src[i]
		if ch == '/' {
			i++
			start := i
			for i < n && !isWS(src[i]) && !isDelim(src[i]) {
				i++
			}
			return pdfToken{kind: tokName, str: string(src[start:i])}, true
		}
		if ch == '(' {
			rawBytes, nextIdx := readPdfLiteralString(src, i)
			i = nextIdx
			return pdfToken{kind: tokString, bytes: rawBytes}, true
		}
		if ch == '<' {
			if i+1 < n && src[i+1] == '<' {
				i += 2
				for i < n {
					if i+1 < n && src[i] == '>' && src[i+1] == '>' {
						i += 2
						break
					}
					if src[i] == '(' {
						_, i = readPdfLiteralString(src, i)
					} else {
						i++
					}
				}
				return pdfToken{kind: tokDict}, true
			}
			rawBytes, nextIdx := readPdfHexString(src, i)
			i = nextIdx
			return pdfToken{kind: tokString, bytes: rawBytes}, true
		}
		if ch == '[' {
			i++
			var arr []pdfToken
			for i < n {
				for i < n && isWS(src[i]) {
					i++
				}
				if i < n && src[i] == ']' {
					i++
					break
				}
				sub, ok := readOne()
				if !ok {
					break
				}
				arr = append(arr, sub)
			}
			return pdfToken{kind: tokArray, items: arr}, true
		}
		if ch == ']' || ch == '>' || ch == ')' {
			i++
			return readOne()
		}

		start := i
		for i < n && !isWS(src[i]) && !isDelim(src[i]) {
			i++
		}
		word := string(src[start:i])
		if v, err := strconv.ParseFloat(word, 64); err == nil {
			return pdfToken{kind: tokNumber, num: v, str: word}, true
		}
		return pdfToken{kind: tokOp, str: word}, true
	}

	for {
		tok, ok := readOne()
		if !ok {
			break
		}
		tokens = append(tokens, tok)
	}
	return tokens
}

func readPdfLiteralString(src []byte, start int) ([]byte, int) {
	var out []byte
	i := start + 1
	depth := 1
	n := len(src)
	for i < n && depth > 0 {
		c := src[i]
		if c == '\\' && i+1 < n {
			i++
			esc := src[i]
			switch esc {
			case 'n':
				out = append(out, '\n')
			case 'r':
				out = append(out, '\r')
			case 't':
				out = append(out, '\t')
			case 'b':
				out = append(out, '\b')
			case 'f':
				out = append(out, '\f')
			case '(', ')', '\\':
				out = append(out, esc)
			case '\r':
				if i+1 < n && src[i+1] == '\n' {
					i++
				}
			case '\n':
				// Line continuation
			default:
				if esc >= '0' && esc <= '7' {
					oct := int(esc - '0')
					for k := 0; k < 2 && i+1 < n && src[i+1] >= '0' && src[i+1] <= '7'; k++ {
						i++
						oct = oct*8 + int(src[i]-'0')
					}
					out = append(out, byte(oct))
				} else {
					out = append(out, esc)
				}
			}
			i++
			continue
		}
		if c == '(' {
			depth++
			out = append(out, c)
		} else if c == ')' {
			depth--
			if depth > 0 {
				out = append(out, c)
			}
		} else {
			out = append(out, c)
		}
		i++
	}
	return out, i
}

func readPdfHexString(src []byte, start int) ([]byte, int) {
	var hexChars []byte
	i := start + 1
	n := len(src)
	for i < n && src[i] != '>' {
		c := src[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			hexChars = append(hexChars, c)
		}
		i++
	}
	if i < n && src[i] == '>' {
		i++
	}
	if len(hexChars)%2 == 1 {
		hexChars = append(hexChars, '0')
	}
	decoded := make([]byte, len(hexChars)/2)
	_, _ = hex.Decode(decoded, hexChars)
	return decoded, i
}

func decodePdfTextBytes(b []byte) string {
	return decodePdfTextWithFont(b, nil)
}

func decodePdfTextWithFont(b []byte, cmap *pdfFontCMap) string {
	if len(b) == 0 {
		return ""
	}
	// UTF-16BE with BOM 0xFE 0xFF (standard for CJK / Chinese strings in AutoCAD & PDF 1.4+)
	if len(b) >= 2 && b[0] == 0xFE && b[1] == 0xFF {
		u16 := make([]uint16, 0, (len(b)-2)/2)
		for i := 2; i+1 < len(b); i += 2 {
			u16 = append(u16, uint16(b[i])<<8|uint16(b[i+1]))
		}
		return strings.TrimSpace(string(utf16.Decode(u16)))
	}
	// Subsetted CIDFont / TrueType /ToUnicode CMap glyph decoding (ISO 32000-1 9.10.3)
	if cmap != nil && len(cmap.glyphs) > 0 {
		var sb strings.Builder
		i := 0
		for i < len(b) {
			if cmap.byteWidth == 2 && i+1 < len(b) {
				code := uint32(b[i])<<8 | uint32(b[i+1])
				if mapped, ok := cmap.glyphs[code]; ok {
					sb.WriteString(mapped)
					i += 2
					continue
				}
				// Skip unmapped 2-byte CID glyph rather than splitting into control/ASCII bytes
				i += 2
				continue
			}
			code1 := uint32(b[i])
			if mapped, ok := cmap.glyphs[code1]; ok {
				sb.WriteString(mapped)
			} else if b[i] >= 32 && b[i] < 127 {
				sb.WriteByte(b[i])
			}
			i++
		}
		return strings.TrimSpace(sb.String())
	}
	if utf8.Valid(b) {
		// Reject strings composed solely of non-printable control bytes (< 0x20)
		hasPrintable := false
		for _, r := range string(b) {
			if r >= 32 {
				hasPrintable = true
				break
			}
		}
		if hasPrintable {
			return strings.TrimSpace(string(b))
		}
		return ""
	}
	// Latin1 / PDFDocEncoding fallback
	runes := make([]rune, 0, len(b))
	for _, c := range b {
		if c >= 32 {
			runes = append(runes, rune(c))
		}
	}
	return strings.TrimSpace(string(runes))
}

var cmapHexTokenRe = regexp.MustCompile(`<([0-9A-Fa-f\s]+)>`)

func decodeUtf16BeHexToString(hexStr string) (string, uint32, int, bool) {
	clean := strings.Map(func(r rune) rune {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F') {
			return r
		}
		return -1
	}, hexStr)
	if len(clean) == 0 {
		return "", 0, 0, false
	}
	if len(clean)%2 == 1 {
		clean = "0" + clean
	}
	raw, err := hex.DecodeString(clean)
	if err != nil || len(raw) == 0 {
		return "", 0, 0, false
	}
	var code uint32
	for _, b := range raw {
		code = (code << 8) | uint32(b)
	}
	if len(raw) == 1 {
		return string(rune(raw[0])), code, 1, true
	}
	if len(raw)%2 == 0 {
		u16 := make([]uint16, 0, len(raw)/2)
		for i := 0; i+1 < len(raw); i += 2 {
			u16 = append(u16, uint16(raw[i])<<8|uint16(raw[i+1]))
		}
		return string(utf16.Decode(u16)), code, len(raw), true
	}
	return string(raw), code, len(raw), true
}

func parseToUnicodeCMap(stream []byte) *pdfFontCMap {
	if len(stream) == 0 {
		return nil
	}
	text := string(stream)
	cmap := &pdfFontCMap{
		byteWidth: 1,
		glyphs:    map[uint32]string{},
	}

	// 1. Detect 2-byte codespace range if declared (e.g. <0000> <FFFF>)
	if csIdx := strings.Index(text, "begincodespacerange"); csIdx >= 0 {
		csEnd := strings.Index(text[csIdx:], "endcodespacerange")
		if csEnd > 0 {
			for _, m := range cmapHexTokenRe.FindAllStringSubmatch(text[csIdx:csIdx+csEnd], -1) {
				_, _, bw, ok := decodeUtf16BeHexToString(m[1])
				if ok && bw >= 2 {
					cmap.byteWidth = 2
				}
			}
		}
	}

	// 2. Parse beginbfchar ... endbfchar pairs: <srcCode> <dstUnicodeUTF16BE>
	searchPos := 0
	for {
		rel := strings.Index(text[searchPos:], "beginbfchar")
		if rel < 0 {
			break
		}
		blockStart := searchPos + rel + len("beginbfchar")
		relEnd := strings.Index(text[blockStart:], "endbfchar")
		if relEnd < 0 {
			break
		}
		block := text[blockStart : blockStart+relEnd]
		hexes := cmapHexTokenRe.FindAllStringSubmatch(block, -1)
		for i := 0; i+1 < len(hexes); i += 2 {
			_, srcCode, bw, ok1 := decodeUtf16BeHexToString(hexes[i][1])
			dstStr, _, _, ok2 := decodeUtf16BeHexToString(hexes[i+1][1])
			if ok1 && ok2 {
				if bw >= 2 {
					cmap.byteWidth = 2
				}
				cmap.glyphs[srcCode] = dstStr
			}
		}
		searchPos = blockStart + relEnd + len("endbfchar")
	}

	// 3. Parse beginbfrange ... endbfrange entries:
	//    Form A: <srcLo> <srcHi> <dstStartHex>
	//    Form B: <srcLo> <srcHi> [<dst0> <dst1> ...]
	searchPos = 0
	for {
		rel := strings.Index(text[searchPos:], "beginbfrange")
		if rel < 0 {
			break
		}
		blockStart := searchPos + rel + len("beginbfrange")
		relEnd := strings.Index(text[blockStart:], "endbfrange")
		if relEnd < 0 {
			break
		}
		block := text[blockStart : blockStart+relEnd]
		bi := 0
		bn := len(block)
		nextHex := func() (string, bool) {
			for bi < bn && block[bi] != '<' {
				bi++
			}
			if bi >= bn {
				return "", false
			}
			end := strings.IndexByte(block[bi:], '>')
			if end < 0 {
				bi = bn
				return "", false
			}
			h := block[bi+1 : bi+end]
			bi += end + 1
			return h, true
		}
		for bi < bn {
			for bi < bn && (block[bi] == ' ' || block[bi] == '\t' || block[bi] == '\r' || block[bi] == '\n') {
				bi++
			}
			if bi >= bn || block[bi] != '<' {
				bi++
				continue
			}
			loHex, okLo := nextHex()
			hiHex, okHi := nextHex()
			if !okLo || !okHi {
				break
			}
			_, loCode, bwLo, vLo := decodeUtf16BeHexToString(loHex)
			_, hiCode, bwHi, vHi := decodeUtf16BeHexToString(hiHex)
			if !vLo || !vHi || hiCode < loCode || hiCode-loCode > 4096 {
				continue
			}
			if bwLo >= 2 || bwHi >= 2 {
				cmap.byteWidth = 2
			}
			for bi < bn && (block[bi] == ' ' || block[bi] == '\t' || block[bi] == '\r' || block[bi] == '\n') {
				bi++
			}
			if bi < bn && block[bi] == '[' {
				arrEnd := strings.IndexByte(block[bi:], ']')
				if arrEnd < 0 {
					break
				}
				arrHexes := cmapHexTokenRe.FindAllStringSubmatch(block[bi:bi+arrEnd], -1)
				for idx, hm := range arrHexes {
					code := loCode + uint32(idx)
					if code > hiCode {
						break
					}
					if dstStr, _, _, okD := decodeUtf16BeHexToString(hm[1]); okD {
						cmap.glyphs[code] = dstStr
					}
				}
				bi += arrEnd + 1
			} else if dstHex, okDst := nextHex(); okDst {
				dstStr, dstBaseCode, _, okD := decodeUtf16BeHexToString(dstHex)
				if okD {
					runes := []rune(dstStr)
					for offset := uint32(0); offset <= hiCode-loCode; offset++ {
						if len(runes) == 1 {
							cmap.glyphs[loCode+offset] = string(runes[0] + rune(offset))
						} else {
							cmap.glyphs[loCode+offset] = string(rune(dstBaseCode + offset))
						}
					}
				}
			}
		}
		searchPos = blockStart + relEnd + len("endbfrange")
	}

	if len(cmap.glyphs) == 0 {
		return nil
	}
	return cmap
}

func buildFontCMapTable(resText string, objects map[int]*pdfRawObject) map[string]*pdfFontCMap {
	refs := buildNamedRefMap(resText, "Font", objects)
	out := map[string]*pdfFontCMap{}
	for fontTag, fontObjNum := range refs {
		fObj, ok := objects[fontObjNum]
		if !ok {
			continue
		}
		toUniNum := extractSingleRef(fObj.dictText, "ToUnicode")
		if toUniNum <= 0 && strings.Contains(fObj.dictText, "/DescendantFonts") {
			for _, rm := range refPairRe.FindAllStringSubmatch(fObj.dictText, -1) {
				rn, _ := strconv.Atoi(rm[1])
				if dObj, ok2 := objects[rn]; ok2 {
					if tu := extractSingleRef(dObj.dictText, "ToUnicode"); tu > 0 {
						toUniNum = tu
						break
					}
				}
			}
		}
		if toUniNum > 0 {
			if tuObj, ok2 := objects[toUniNum]; ok2 && tuObj.hasStream && len(tuObj.streamData) > 0 {
				if parsed := parseToUnicodeCMap(tuObj.streamData); parsed != nil {
					out[fontTag] = parsed
				}
			}
		}
	}
	return out
}

type pdfSubpath struct {
	pts    []pdfPoint
	closed bool
}

type pdfVectorExtractor struct {
	objects      map[int]*pdfRawObject
	ocgNames     map[int]string
	mediaBoxArea float64
	ptToModelMm  float64
	originXPt    float64
	originYPt    float64
	paths        []pdfVectorPath
	texts        []pdfTextItem
	layerSet     map[string]int
}

func (e *pdfVectorExtractor) toModelMm(pt pdfPoint) pdfPoint {
	return pdfPoint{
		x: (pt.x - e.originXPt) * e.ptToModelMm,
		y: (pt.y - e.originYPt) * e.ptToModelMm,
	}
}

func (e *pdfVectorExtractor) registerLayer(name string, rgb [3]float64) string {
	clean := sanitizeLayerName(name)
	if clean == "" {
		clean = "PDF-VECTOR"
	}
	if _, exists := e.layerSet[clean]; !exists {
		e.layerSet[clean] = rgbToAciColor(clean, rgb)
	}
	return clean
}

func (e *pdfVectorExtractor) executeStream(
	streamBytes []byte,
	initState pdfGState,
	propLayers map[string]string,
	xobjects map[string]int,
	fonts map[string]*pdfFontCMap,
	depth int,
) {
	if depth > 6 || len(streamBytes) == 0 {
		return
	}
	tokens := tokenizePdfStream(streamBytes)
	state := initState
	if state.fontSize <= 0 {
		state.fontSize = 10.0
	}
	var stateStack []pdfGState
	var mcLayerStack []string

	var subpaths []pdfSubpath
	var curPts []pdfPoint
	var curPos pdfPoint

	// Text state
	inText := false
	textMatrix := [6]float64{1, 0, 0, 1, 0, 0}
	textLineMatrix := [6]float64{1, 0, 0, 1, 0, 0}
	textLeading := 12.0

	activeFontCMap := func() *pdfFontCMap {
		if state.fontName == "" || fonts == nil {
			return nil
		}
		return fonts[state.fontName]
	}

	var args []pdfToken
	popNums := func(want int) ([]float64, bool) {
		if len(args) < want {
			return nil, false
		}
		res := make([]float64, want)
		base := len(args) - want
		for k := 0; k < want; k++ {
			if args[base+k].kind != tokNumber {
				return nil, false
			}
			res[k] = args[base+k].num
		}
		return res, true
	}

	flushCurSubpath := func(closed bool) {
		if len(curPts) >= 2 {
			subpaths = append(subpaths, pdfSubpath{pts: curPts, closed: closed})
		}
		curPts = nil
	}

	resolveActiveLayer := func(defaultKind string) string {
		for idx := len(mcLayerStack) - 1; idx >= 0; idx-- {
			if mcLayerStack[idx] != "" {
				return mcLayerStack[idx]
			}
		}
		return defaultKind
	}

	emitPaintedPaths := func(forceClose bool, useFillColor bool) {
		flushCurSubpath(false)
		if len(subpaths) == 0 {
			return
		}
		color := state.strokeRGB
		if useFillColor {
			color = state.fillRGB
		}
		for _, sp := range subpaths {
			if len(sp.pts) < 2 {
				continue
			}
			closed := sp.closed || forceClose
			pts := sp.pts
			if len(pts) >= 3 && math.Hypot(pts[0].x-pts[len(pts)-1].x, pts[0].y-pts[len(pts)-1].y) < 1e-2 {
				closed = true
				pts = pts[:len(pts)-1]
			}
			if len(pts) < 2 {
				continue
			}

			// Transform from local user space through CTM into page pt, then check if full-page white background fill
			pagePts := make([]pdfPoint, len(pts))
			minX, minY := math.Inf(1), math.Inf(1)
			maxX, maxY := math.Inf(-1), math.Inf(-1)
			for idx, p := range pts {
				tp := applyAffine(state.ctm, p.x, p.y)
				pagePts[idx] = tp
				minX = math.Min(minX, tp.x)
				minY = math.Min(minY, tp.y)
				maxX = math.Max(maxX, tp.x)
				maxY = math.Max(maxY, tp.y)
			}
			bboxArea := (maxX - minX) * (maxY - minY)
			if useFillColor && e.mediaBoxArea > 0 && bboxArea >= e.mediaBoxArea*0.92 &&
				state.fillRGB[0] >= 0.95 && state.fillRGB[1] >= 0.95 && state.fillRGB[2] >= 0.95 {
				continue
			}

			mmPts := make([]pdfPoint, 0, len(pagePts))
			for _, pp := range pagePts {
				mp := e.toModelMm(pp)
				if len(mmPts) == 0 || math.Hypot(mp.x-mmPts[len(mmPts)-1].x, mp.y-mmPts[len(mmPts)-1].y) > 0.05 {
					mmPts = append(mmPts, mp)
				}
			}
			if closed && len(mmPts) >= 3 && math.Hypot(mmPts[0].x-mmPts[len(mmPts)-1].x, mmPts[0].y-mmPts[len(mmPts)-1].y) <= 0.05 {
				mmPts = mmPts[:len(mmPts)-1]
			}
			if len(mmPts) < 2 {
				continue
			}

			layer := e.registerLayer(resolveActiveLayer("PDF-GEOM"), color)
			e.paths = append(e.paths, pdfVectorPath{
				layer:  layer,
				points: mmPts,
				closed: closed && len(mmPts) >= 3,
				rgb:    color,
			})
		}
		subpaths = nil
	}

	emitTextString := func(txt string) {
		txt = strings.TrimSpace(txt)
		if txt == "" {
			return
		}
		fullM := mulAffine(textMatrix, state.ctm)
		posPt := pdfPoint{x: fullM[4], y: fullM[5]}
		posMm := e.toModelMm(posPt)
		scaleFactor := math.Hypot(fullM[0], fullM[1])
		if scaleFactor < 1e-4 {
			scaleFactor = 1.0
		}
		heightMm := math.Max(120.0, math.Abs(state.fontSize)*scaleFactor*e.ptToModelMm*0.78)
		rotRad := math.Atan2(fullM[1], fullM[0])
		rotDeg := rotRad * 180.0 / math.Pi

		layer := e.registerLayer(resolveActiveLayer("A-TEXT"), state.fillRGB)
		e.texts = append(e.texts, pdfTextItem{
			layer:   layer,
			x:       posMm.x,
			y:       posMm.y,
			height:  heightMm,
			rotDeg:  rotDeg,
			content: txt,
		})
	}

	for _, tok := range tokens {
		if tok.kind != tokOp {
			args = append(args, tok)
			continue
		}
		op := tok.str
		switch op {
		case "q":
			stateStack = append(stateStack, state)
		case "Q":
			if len(stateStack) > 0 {
				state = stateStack[len(stateStack)-1]
				stateStack = stateStack[:len(stateStack)-1]
			}
		case "cm":
			if nums, ok := popNums(6); ok {
				m := [6]float64{nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]}
				state.ctm = mulAffine(m, state.ctm)
			}
		case "w":
			if nums, ok := popNums(1); ok {
				state.lineWidth = nums[0]
			}
		case "RG":
			if nums, ok := popNums(3); ok {
				state.strokeRGB = [3]float64{nums[0], nums[1], nums[2]}
			}
		case "rg":
			if nums, ok := popNums(3); ok {
				state.fillRGB = [3]float64{nums[0], nums[1], nums[2]}
			}
		case "G":
			if nums, ok := popNums(1); ok {
				state.strokeRGB = [3]float64{nums[0], nums[0], nums[0]}
			}
		case "g":
			if nums, ok := popNums(1); ok {
				state.fillRGB = [3]float64{nums[0], nums[0], nums[0]}
			}
		case "K":
			if nums, ok := popNums(4); ok {
				c, m, y, k := nums[0], nums[1], nums[2], nums[3]
				state.strokeRGB = [3]float64{(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)}
			}
		case "k":
			if nums, ok := popNums(4); ok {
				c, m, y, k := nums[0], nums[1], nums[2], nums[3]
				state.fillRGB = [3]float64{(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)}
			}
		case "BMC":
			layer := ""
			if len(args) >= 1 && args[len(args)-1].kind == tokName {
				tag := args[len(args)-1].str
				if mapped, ok := propLayers[tag]; ok {
					layer = mapped
				}
			}
			mcLayerStack = append(mcLayerStack, layer)
		case "BDC":
			layer := ""
			if len(args) >= 2 {
				tagTok := args[len(args)-2]
				propTok := args[len(args)-1]
				if propTok.kind == tokName {
					if mapped, ok := propLayers[propTok.str]; ok {
						layer = mapped
					} else if tagTok.kind == tokName && tagTok.str == "OC" {
						layer = sanitizeLayerName(propTok.str)
					}
				}
			}
			mcLayerStack = append(mcLayerStack, layer)
		case "EMC":
			if len(mcLayerStack) > 0 {
				mcLayerStack = mcLayerStack[:len(mcLayerStack)-1]
			}

		// Path Construction
		case "m":
			if nums, ok := popNums(2); ok {
				flushCurSubpath(false)
				curPos = pdfPoint{x: nums[0], y: nums[1]}
				curPts = []pdfPoint{curPos}
			}
		case "l":
			if nums, ok := popNums(2); ok {
				p := pdfPoint{x: nums[0], y: nums[1]}
				if len(curPts) == 0 {
					curPts = []pdfPoint{curPos}
				}
				curPts = append(curPts, p)
				curPos = p
			}
		case "c":
			if nums, ok := popNums(6); ok {
				if len(curPts) == 0 {
					curPts = []pdfPoint{curPos}
				}
				p0 := curPos
				p1 := pdfPoint{x: nums[0], y: nums[1]}
				p2 := pdfPoint{x: nums[2], y: nums[3]}
				p3 := pdfPoint{x: nums[4], y: nums[5]}
				curPts = append(curPts, sampleCubicBezier(p0, p1, p2, p3, 12)...)
				curPos = p3
			}
		case "v":
			if nums, ok := popNums(4); ok {
				if len(curPts) == 0 {
					curPts = []pdfPoint{curPos}
				}
				p0 := curPos
				p2 := pdfPoint{x: nums[0], y: nums[1]}
				p3 := pdfPoint{x: nums[2], y: nums[3]}
				curPts = append(curPts, sampleCubicBezier(p0, p0, p2, p3, 12)...)
				curPos = p3
			}
		case "y":
			if nums, ok := popNums(4); ok {
				if len(curPts) == 0 {
					curPts = []pdfPoint{curPos}
				}
				p0 := curPos
				p1 := pdfPoint{x: nums[0], y: nums[1]}
				p3 := pdfPoint{x: nums[2], y: nums[3]}
				curPts = append(curPts, sampleCubicBezier(p0, p1, p3, p3, 12)...)
				curPos = p3
			}
		case "re":
			if nums, ok := popNums(4); ok {
				flushCurSubpath(false)
				rx, ry, rw, rh := nums[0], nums[1], nums[2], nums[3]
				rectPts := []pdfPoint{
					{x: rx, y: ry},
					{x: rx + rw, y: ry},
					{x: rx + rw, y: ry + rh},
					{x: rx, y: ry + rh},
				}
				subpaths = append(subpaths, pdfSubpath{pts: rectPts, closed: true})
				curPos = pdfPoint{x: rx, y: ry}
			}
		case "h":
			flushCurSubpath(true)

		// Path Painting
		case "S":
			emitPaintedPaths(false, false)
		case "s":
			emitPaintedPaths(true, false)
		case "f", "F", "f*":
			emitPaintedPaths(true, true)
		case "B", "B*":
			emitPaintedPaths(false, false)
		case "b", "b*":
			emitPaintedPaths(true, false)
		case "n":
			curPts = nil
			subpaths = nil

		// Text Objects
		case "BT":
			inText = true
			textMatrix = [6]float64{1, 0, 0, 1, 0, 0}
			textLineMatrix = [6]float64{1, 0, 0, 1, 0, 0}
		case "ET":
			inText = false
		case "Tf":
			if len(args) >= 1 && args[len(args)-1].kind == tokNumber {
				state.fontSize = args[len(args)-1].num
			}
			if len(args) >= 2 && args[len(args)-2].kind == tokName {
				state.fontName = args[len(args)-2].str
			}
		case "TL":
			if nums, ok := popNums(1); ok {
				textLeading = nums[0]
			}
		case "Tm":
			if nums, ok := popNums(6); ok {
				m := [6]float64{nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]}
				textMatrix = m
				textLineMatrix = m
			}
		case "Td":
			if nums, ok := popNums(2); ok {
				tr := [6]float64{1, 0, 0, 1, nums[0], nums[1]}
				textLineMatrix = mulAffine(tr, textLineMatrix)
				textMatrix = textLineMatrix
			}
		case "TD":
			if nums, ok := popNums(2); ok {
				textLeading = -nums[1]
				tr := [6]float64{1, 0, 0, 1, nums[0], nums[1]}
				textLineMatrix = mulAffine(tr, textLineMatrix)
				textMatrix = textLineMatrix
			}
		case "T*":
			tr := [6]float64{1, 0, 0, 1, 0, -textLeading}
			textLineMatrix = mulAffine(tr, textLineMatrix)
			textMatrix = textLineMatrix
		case "Tj":
			if inText && len(args) >= 1 && args[len(args)-1].kind == tokString {
				emitTextString(decodePdfTextWithFont(args[len(args)-1].bytes, activeFontCMap()))
			}
		case "'":
			if inText && len(args) >= 1 && args[len(args)-1].kind == tokString {
				tr := [6]float64{1, 0, 0, 1, 0, -textLeading}
				textLineMatrix = mulAffine(tr, textLineMatrix)
				textMatrix = textLineMatrix
				emitTextString(decodePdfTextWithFont(args[len(args)-1].bytes, activeFontCMap()))
			}
		case "\"":
			if inText && len(args) >= 1 && args[len(args)-1].kind == tokString {
				tr := [6]float64{1, 0, 0, 1, 0, -textLeading}
				textLineMatrix = mulAffine(tr, textLineMatrix)
				textMatrix = textLineMatrix
				emitTextString(decodePdfTextWithFont(args[len(args)-1].bytes, activeFontCMap()))
			}
		case "TJ":
			if inText && len(args) >= 1 && args[len(args)-1].kind == tokArray {
				var sb strings.Builder
				curCMap := activeFontCMap()
				for _, item := range args[len(args)-1].items {
					if item.kind == tokString {
						sb.WriteString(decodePdfTextWithFont(item.bytes, curCMap))
					} else if item.kind == tokNumber && item.num < -180 {
						sb.WriteByte(' ')
					}
				}
				emitTextString(sb.String())
			}

		// Nested Form XObject
		case "Do":
			if len(args) >= 1 && args[len(args)-1].kind == tokName {
				xName := args[len(args)-1].str
				if objNum, ok := xobjects[xName]; ok {
					if xObj, ok2 := e.objects[objNum]; ok2 && xObj.hasStream && strings.Contains(xObj.dictText, "/Form") {
						subState := state
						if fm, ok3 := parseFormMatrix(xObj.dictText); ok3 {
							subState.ctm = mulAffine(fm, subState.ctm)
						}
						xResText := resolveResourcesDictText(xObj.dictText, e.objects)
						subProps := propLayers
						if strings.Contains(xResText, "/Properties") {
							merged := map[string]string{}
							for k, v := range propLayers {
								merged[k] = v
							}
							for k, v := range buildPropertyOCGMap(xResText, e.objects, e.ocgNames) {
								merged[k] = v
							}
							subProps = merged
						}
						subXObjs := xobjects
						if strings.Contains(xResText, "/XObject") {
							merged := map[string]int{}
							for k, v := range xobjects {
								merged[k] = v
							}
							for k, v := range buildNamedRefMap(xResText, "XObject", e.objects) {
								merged[k] = v
							}
							subXObjs = merged
						}
						subFonts := fonts
						if strings.Contains(xResText, "/Font") {
							merged := map[string]*pdfFontCMap{}
							for k, v := range fonts {
								merged[k] = v
							}
							for k, v := range buildFontCMapTable(xResText, e.objects) {
								merged[k] = v
							}
							subFonts = merged
						}
						e.executeStream(xObj.streamData, subState, subProps, subXObjs, subFonts, depth+1)
					}
				}
			}
		}
		args = args[:0]
	}
}

var formMatrixRe = regexp.MustCompile(`/Matrix\s*\[\s*([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s*\]`)

func parseFormMatrix(dt string) ([6]float64, bool) {
	m := formMatrixRe.FindStringSubmatch(dt)
	if len(m) != 7 {
		return [6]float64{}, false
	}
	var res [6]float64
	for i := 0; i < 6; i++ {
		v, err := strconv.ParseFloat(m[i+1], 64)
		if err != nil {
			return [6]float64{}, false
		}
		res[i] = v
	}
	return res, true
}

func sampleCubicBezier(p0, p1, p2, p3 pdfPoint, steps int) []pdfPoint {
	if steps < 4 {
		steps = 8
	}
	out := make([]pdfPoint, 0, steps)
	for i := 1; i <= steps; i++ {
		t := float64(i) / float64(steps)
		mt := 1 - t
		x := mt*mt*mt*p0.x + 3*mt*mt*t*p1.x + 3*mt*t*t*p2.x + t*t*t*p3.x
		y := mt*mt*mt*p0.y + 3*mt*mt*t*p1.y + 3*mt*t*t*p2.y + t*t*t*p3.y
		out = append(out, pdfPoint{x: x, y: y})
	}
	return out
}

func sanitizeLayerName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "PDF-GEOM"
	}
	s = unsafeLayerCharRe.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-")
	if s == "" {
		return "PDF-GEOM"
	}
	if runes := []rune(s); len(runes) > 48 {
		s = strings.Trim(string(runes[:48]), "-")
	}
	if s == "" {
		return "PDF-GEOM"
	}
	return s
}

func rgbToAciColor(layerName string, rgb [3]float64) int {
	u := strings.ToUpper(layerName)
	switch {
	case strings.Contains(u, "WALL"):
		return 7
	case strings.Contains(u, "CURTAIN"):
		return 4
	case strings.Contains(u, "ROAD"):
		return 8
	case strings.Contains(u, "PLOT") || strings.Contains(u, "GREEN"):
		return 3
	case strings.Contains(u, "CCTV") || strings.Contains(u, "FIRE"):
		return 1
	case strings.Contains(u, "TEXT"):
		return 2
	}
	r, g, b := rgb[0], rgb[1], rgb[2]
	if r > 0.7 && g < 0.35 && b < 0.35 {
		return 1
	}
	if r > 0.7 && g > 0.7 && b < 0.35 {
		return 2
	}
	if g > 0.6 && r < 0.4 && b < 0.4 {
		return 3
	}
	if b > 0.65 && g > 0.65 && r < 0.35 {
		return 4
	}
	if b > 0.65 && r < 0.4 {
		return 5
	}
	return 7
}

func serializeExtractedPdfToDxf(paths []pdfVectorPath, texts []pdfTextItem, layerColors map[string]int) string {
	minX, minY := math.Inf(1), math.Inf(1)
	maxX, maxY := math.Inf(-1), math.Inf(-1)
	touchPt := func(x, y float64) {
		if x < minX {
			minX = x
		}
		if y < minY {
			minY = y
		}
		if x > maxX {
			maxX = x
		}
		if y > maxY {
			maxY = y
		}
	}
	for _, p := range paths {
		for _, pt := range p.points {
			touchPt(pt.x, pt.y)
		}
	}
	for _, t := range texts {
		touchPt(t.x, t.y)
	}
	if !math.IsInf(minX, 0) {
		minX -= 500
		minY -= 500
		maxX += 500
		maxY += 500
	} else {
		minX, minY, maxX, maxY = 0, 0, 10000, 10000
	}

	layers := make([]string, 0, len(layerColors)+1)
	if _, has0 := layerColors["0"]; !has0 {
		layers = append(layers, "0")
	}
	for name := range layerColors {
		layers = append(layers, name)
	}
	sort.Strings(layers)

	handleSeq := 0x100
	nextHandle := func() string {
		handleSeq++
		return fmt.Sprintf("%X", handleSeq)
	}

	var out []string
	out = append(out,
		"0", "SECTION",
		"2", "HEADER",
		"9", "$ACADVER", "1", "AC1015",
		"9", "$DWGCODEPAGE", "3", "UTF-8",
		"9", "$INSUNITS", "70", "4",
		"9", "$HANDSEED", "5", "FFFF",
		"9", "$EXTMIN", "10", fmt.Sprintf("%.2f", minX), "20", fmt.Sprintf("%.2f", minY), "30", "0.0",
		"9", "$EXTMAX", "10", fmt.Sprintf("%.2f", maxX), "20", fmt.Sprintf("%.2f", maxY), "30", "0.0",
		"9", "$TILEMODE", "70", "1",
		"0", "ENDSEC",
		"0", "SECTION",
		"2", "TABLES",
		"0", "TABLE", "2", "LTYPE", "70", "1",
		"0", "LTYPE", "2", "CONTINUOUS", "70", "0", "3", "Solid line", "72", "65", "73", "0", "40", "0.0",
		"0", "ENDTAB",
		"0", "TABLE", "2", "LAYER", "70", strconv.Itoa(len(layers)),
	)
	for _, lname := range layers {
		col := layerColors[lname]
		if col <= 0 {
			col = 7
		}
		out = append(out, "0", "LAYER", "2", lname, "70", "0", "62", strconv.Itoa(col), "6", "CONTINUOUS", "370", "-1")
	}
	out = append(out,
		"0", "ENDTAB",
		"0", "TABLE", "2", "STYLE", "70", "1",
		"0", "STYLE", "2", "STANDARD", "70", "0", "40", "0.0", "41", "1.0", "50", "0.0", "71", "0", "42", "250.0", "3", "txt", "4", "",
		"0", "ENDTAB",
		"0", "TABLE", "2", "DIMSTYLE", "70", "1",
		"0", "DIMSTYLE", "2", "STANDARD", "70", "0", "40", "1.0", "140", "280.0", "41", "180.0",
		"0", "ENDTAB",
		"0", "TABLE", "2", "BLOCK_RECORD", "70", "2",
		"0", "BLOCK_RECORD", "5", "1F", "330", "1", "100", "AcDbSymbolTableRecord", "100", "AcDbBlockTableRecord", "2", "*Model_Space", "340", "E1", "70", "0", "280", "1", "281", "0",
		"0", "BLOCK_RECORD", "5", "21", "330", "1", "100", "AcDbSymbolTableRecord", "100", "AcDbBlockTableRecord", "2", "*Paper_Space", "340", "E2", "70", "0", "280", "1", "281", "0",
		"0", "ENDTAB",
		"0", "ENDSEC",
		"0", "SECTION",
		"2", "BLOCKS",
		"0", "BLOCK", "5", "A1", "330", "1F", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockBegin", "2", "*Model_Space", "70", "0", "10", "0.0", "20", "0.0", "30", "0.0", "3", "*Model_Space", "1", "",
		"0", "ENDBLK", "5", "A1E", "330", "1F", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockEnd",
		"0", "BLOCK", "5", "A2", "330", "21", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockBegin", "2", "*Paper_Space", "70", "0", "10", "0.0", "20", "0.0", "30", "0.0", "3", "*Paper_Space", "1", "",
		"0", "ENDBLK", "5", "A2E", "330", "21", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockEnd",
		"0", "ENDSEC",
		"0", "SECTION",
		"2", "ENTITIES",
	)

	for _, p := range paths {
		if len(p.points) == 2 && !p.closed {
			out = append(out,
				"0", "LINE",
				"5", nextHandle(),
				"330", "1F",
				"100", "AcDbEntity",
				"8", p.layer,
				"100", "AcDbLine",
				"10", fmt.Sprintf("%.2f", p.points[0].x), "20", fmt.Sprintf("%.2f", p.points[0].y), "30", "0.0",
				"11", fmt.Sprintf("%.2f", p.points[1].x), "21", fmt.Sprintf("%.2f", p.points[1].y), "31", "0.0",
			)
		} else if len(p.points) >= 2 {
			closedFlag := "0"
			if p.closed {
				closedFlag = "1"
			}
			out = append(out,
				"0", "LWPOLYLINE",
				"5", nextHandle(),
				"330", "1F",
				"100", "AcDbEntity",
				"8", p.layer,
				"100", "AcDbPolyline",
				"90", strconv.Itoa(len(p.points)),
				"70", closedFlag,
				"43", "0.0",
			)
			for _, pt := range p.points {
				out = append(out, "10", fmt.Sprintf("%.2f", pt.x), "20", fmt.Sprintf("%.2f", pt.y))
			}
		}
	}

	for _, t := range texts {
		cleanTxt := strings.ReplaceAll(strings.ReplaceAll(t.content, "\r", " "), "\n", " ")
		if cleanTxt == "" {
			continue
		}
		out = append(out,
			"0", "TEXT",
			"5", nextHandle(),
			"330", "1F",
			"100", "AcDbEntity",
			"8", t.layer,
			"100", "AcDbText",
			"10", fmt.Sprintf("%.2f", t.x), "20", fmt.Sprintf("%.2f", t.y), "30", "0.0",
			"40", fmt.Sprintf("%.2f", t.height),
			"1", cleanTxt,
			"50", fmt.Sprintf("%.2f", t.rotDeg),
			"7", "STANDARD",
			"100", "AcDbText",
		)
	}

	out = append(out,
		"0", "ENDSEC",
		"0", "SECTION",
		"2", "OBJECTS",
		"0", "DICTIONARY", "5", "C", "330", "0", "100", "AcDbDictionary", "281", "1", "3", "ACAD_LAYOUT", "350", "D",
		"0", "DICTIONARY", "5", "D", "102", "{ACAD_REACTORS", "330", "C", "102", "}", "330", "C", "100", "AcDbDictionary", "281", "1", "3", "Model", "350", "E1", "3", "Layout1", "350", "E2",
		"0", "LAYOUT", "5", "E1", "102", "{ACAD_REACTORS", "330", "D", "102", "}", "330", "D", "100", "AcDbPlotSettings", "1", "", "2", "none_device", "4", "ISO_A3_(420.00_x_297.00_MM)", "6", "",
		"40", "0.0", "41", "0.0", "42", "0.0", "43", "0.0", "44", "420.0", "45", "297.0", "46", "0.0", "47", "0.0", "48", "0.0", "49", "0.0",
		"140", "0.0", "141", "0.0", "142", "1.0", "143", "1.0", "70", "0", "72", "1", "73", "1", "74", "5", "7", "", "75", "16", "147", "1.0", "148", "0.0", "149", "0.0",
		"100", "AcDbLayout", "1", "Model", "70", "1", "71", "0", "10", fmt.Sprintf("%.2f", minX), "20", fmt.Sprintf("%.2f", minY), "11", fmt.Sprintf("%.2f", maxX), "21", fmt.Sprintf("%.2f", maxY),
		"12", "0.0", "22", "0.0", "32", "0.0", "14", fmt.Sprintf("%.2f", minX), "24", fmt.Sprintf("%.2f", minY), "34", "0.0", "15", fmt.Sprintf("%.2f", maxX), "25", fmt.Sprintf("%.2f", maxY), "35", "0.0",
		"146", "0.0", "13", "0.0", "23", "0.0", "33", "0.0", "16", "1.0", "26", "0.0", "36", "0.0", "17", "0.0", "27", "1.0", "37", "0.0", "76", "0", "330", "1F",
		"0", "LAYOUT", "5", "E2", "102", "{ACAD_REACTORS", "330", "D", "102", "}", "330", "D", "100", "AcDbPlotSettings", "1", "", "2", "none_device", "4", "ISO_A3_(420.00_x_297.00_MM)", "6", "",
		"40", "0.0", "41", "0.0", "42", "0.0", "43", "0.0", "44", "420.0", "45", "297.0", "46", "0.0", "47", "0.0", "48", "0.0", "49", "0.0",
		"140", "0.0", "141", "0.0", "142", "1.0", "143", "1.0", "70", "688", "72", "1", "73", "1", "74", "5", "7", "", "75", "16", "147", "1.0", "148", "0.0", "149", "0.0",
		"100", "AcDbLayout", "1", "Layout1", "70", "1", "71", "1", "10", "0.0", "20", "0.0", "11", "420.0", "21", "297.0",
		"12", "0.0", "22", "0.0", "32", "0.0", "14", "0.0", "24", "0.0", "34", "0.0", "15", "420.0", "25", "297.0", "35", "0.0",
		"146", "0.0", "13", "0.0", "23", "0.0", "33", "0.0", "16", "1.0", "26", "0.0", "36", "0.0", "17", "0.0", "27", "1.0", "37", "0.0", "76", "0", "330", "21",
		"0", "ENDSEC",
		"0", "EOF",
	)
	return strings.Join(out, "\n") + "\n"
}
