//go:build windows

package main

import (
	"testing"
	"unsafe"
)

func TestWindowsFullscreenPlacementTrackerSnappedWindow(t *testing.T) {
	const hwnd uintptr = 0x123456
	snapped := winRect{Left: -7, Top: 0, Right: 967, Bottom: 1047}
	currentRect := snapped
	var postedMsgs []uint32
	var forcedRects []winRect

	tracker := &fullscreenPlacementTracker{
		states: make(map[uintptr]*fullscreenWindowState),
		getRect: func(h uintptr) (winRect, bool) {
			if h != hwnd {
				return winRect{}, false
			}
			return currentRect, true
		},
		isZoomed: func(uintptr) bool { return false },
		setRect: func(_ uintptr, rc winRect) {
			forcedRects = append(forcedRects, rc)
			currentRect = rc
		},
		postMsg: func(_ uintptr, msg uint32) {
			postedMsgs = append(postedMsgs, msg)
		},
	}

	const wsOverlappedWindow uint32 = 0x00CF0000
	const wsVisible uint32 = 0x10000000

	// 1. Entering fullscreen from a snapped (non-maximized) window captures GetWindowRect.
	enterStyle := winStyleStruct{
		StyleOld: wsOverlappedWindow | wsVisible,
		StyleNew: wsPopup | wsVisible,
	}
	if _, handled := tracker.intercept(hwnd, wmStyleChanging, uintptr(uint32(0xFFFFFFF0)), uintptr(unsafe.Pointer(&enterStyle))); handled {
		t.Fatal("WM_STYLECHANGING should not short-circuit WndProc")
	}

	// Simulate Wails resizing the window to fullscreen monitor bounds.
	currentRect = winRect{Left: 0, Top: 0, Right: 1920, Bottom: 1080}

	// 2. Exiting fullscreen removes WS_POPUP and arms restoration.
	exitStyle := winStyleStruct{
		StyleOld: wsPopup | wsVisible,
		StyleNew: wsOverlappedWindow | wsVisible,
	}
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&exitStyle)))
	if len(postedMsgs) != 1 || postedMsgs[0] != wmEndFullscreenRestore {
		t.Fatalf("expected wmEndFullscreenRestore to be posted, got %v", postedMsgs)
	}

	// 3. SetWindowPlacement sends WM_WINDOWPOSCHANGING with stale unsnapped RcNormalPosition.
	wp := winWindowPos{
		HWND:  hwnd,
		X:     320,
		Y:     130,
		CX:    1280,
		CY:    820,
		Flags: swpNoZOrder | swpNoActivate,
	}
	tracker.intercept(hwnd, wmWindowPosChanging, 0, uintptr(unsafe.Pointer(&wp)))
	if wp.X != snapped.Left || wp.Y != snapped.Top || wp.CX != snapped.Right-snapped.Left || wp.CY != snapped.Bottom-snapped.Top {
		t.Fatalf("expected WINDOWPOS to be rewritten to snapped rect %+v, got X=%d Y=%d CX=%d CY=%d", snapped, wp.X, wp.Y, wp.CX, wp.CY)
	}
	currentRect = snapped

	// 4. Subsequent wmEndFullscreenRestore verifies bounds match and clears state without redundant SetWindowPos.
	if _, handled := tracker.intercept(hwnd, wmEndFullscreenRestore, 0, 0); !handled {
		t.Fatal("expected wmEndFullscreenRestore to be handled")
	}
	if len(forcedRects) != 0 {
		t.Fatalf("expected no fallback SetWindowPos when WM_WINDOWPOSCHANGING already restored rect, got %v", forcedRects)
	}
	if len(tracker.states) != 0 {
		t.Fatalf("expected state map to be cleaned up, still has %d entries", len(tracker.states))
	}
}

func TestWindowsFullscreenPlacementTrackerFallbackSetWindowPos(t *testing.T) {
	const hwnd uintptr = 0x222222
	snapped := winRect{Left: -1920, Top: 0, Right: -960, Bottom: 1040}
	currentRect := snapped
	var forcedRects []winRect

	tracker := &fullscreenPlacementTracker{
		states:   make(map[uintptr]*fullscreenWindowState),
		getRect:  func(uintptr) (winRect, bool) { return currentRect, true },
		isZoomed: func(uintptr) bool { return false },
		setRect: func(_ uintptr, rc winRect) {
			forcedRects = append(forcedRects, rc)
			currentRect = rc
		},
		postMsg: func(uintptr, uint32) {},
	}

	enterStyle := winStyleStruct{StyleOld: 0x10CF0000, StyleNew: wsPopup | 0x10000000}
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&enterStyle)))

	// Simulate stale unsnapped rect surviving SetWindowPlacement (no WM_WINDOWPOSCHANGING).
	currentRect = winRect{Left: -1600, Top: 100, Right: -320, Bottom: 920}

	exitStyle := winStyleStruct{StyleOld: wsPopup | 0x10000000, StyleNew: 0x10CF0000}
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&exitStyle)))
	tracker.intercept(hwnd, wmEndFullscreenRestore, 0, 0)

	if len(forcedRects) != 1 || forcedRects[0] != snapped {
		t.Fatalf("expected fallback SetWindowPos to %+v, got %+v", snapped, forcedRects)
	}
}

func TestWindowsFullscreenPlacementTrackerPreservesMaximized(t *testing.T) {
	const hwnd uintptr = 0x333333
	var posted int

	tracker := &fullscreenPlacementTracker{
		states:   make(map[uintptr]*fullscreenWindowState),
		getRect:  func(uintptr) (winRect, bool) { return winRect{0, 0, 1920, 1040}, true },
		isZoomed: func(uintptr) bool { return true },
		setRect:  func(uintptr, winRect) { t.Fatal("should not call SetWindowPos for maximized window") },
		postMsg:  func(uintptr, uint32) { posted++ },
	}

	enterStyle := winStyleStruct{StyleOld: 0x10CF0000 | wsMaximize, StyleNew: wsPopup | 0x10000000 | wsMaximize}
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&enterStyle)))

	exitStyle := winStyleStruct{StyleOld: wsPopup | 0x10000000, StyleNew: 0x10CF0000 | wsMaximize}
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&exitStyle)))

	wp := winWindowPos{HWND: hwnd, X: 320, Y: 130, CX: 1280, CY: 820}
	tracker.intercept(hwnd, wmWindowPosChanging, 0, uintptr(unsafe.Pointer(&wp)))

	if posted != 0 || wp.X != 320 || wp.CX != 1280 {
		t.Fatalf("maximized window transition should not be altered (posted=%d, wp=%+v)", posted, wp)
	}
}

func TestWindowsFullscreenPlacementTrackerStalePostAndDestroy(t *testing.T) {
	const hwnd uintptr = 0x444444
	snapped := winRect{Left: 960, Top: 0, Right: 1920, Bottom: 1040}
	currentRect := snapped
	var forced int

	tracker := &fullscreenPlacementTracker{
		states:   make(map[uintptr]*fullscreenWindowState),
		getRect:  func(uintptr) (winRect, bool) { return currentRect, true },
		isZoomed: func(uintptr) bool { return false },
		setRect:  func(uintptr, winRect) { forced++ },
		postMsg:  func(uintptr, uint32) {},
	}

	enterStyle := winStyleStruct{StyleOld: 0x10CF0000, StyleNew: wsPopup | 0x10000000}
	exitStyle := winStyleStruct{StyleOld: wsPopup | 0x10000000, StyleNew: 0x10CF0000}

	// Enter -> Exit -> immediately Re-enter before wmEndFullscreenRestore is pumped.
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&enterStyle)))
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&exitStyle)))
	tracker.intercept(hwnd, wmStyleChanging, ^uintptr(15), uintptr(unsafe.Pointer(&enterStyle)))
	currentRect = winRect{Left: 0, Top: 0, Right: 1920, Bottom: 1080}

	// Stale posted message from first exit must NOT overwrite the re-entered fullscreen window.
	tracker.intercept(hwnd, wmEndFullscreenRestore, 0, 0)
	if forced != 0 {
		t.Fatalf("stale wmEndFullscreenRestore should not restore while back in fullscreen (forced=%d)", forced)
	}

	// Window destroy cleans up state.
	tracker.intercept(hwnd, wmNcDestroy, 0, 0)
	if len(tracker.states) != 0 {
		t.Fatalf("expected WM_NCDESTROY to remove state, got %d entries", len(tracker.states))
	}
}


func TestInteractiveLauncherTaskXML(t *testing.T) {
	exeWithSpaces := `C:\Program Files\Loupe\Loupe for Rex\loupe.exe`
	xmlStr, err := buildInteractiveLauncherTaskXML("S-1-5-21-12345-67890-1001", exeWithSpaces)
	if err != nil {
		t.Fatalf("buildInteractiveLauncherTaskXML failed: %v", err)
	}

	// Encode to UTF-16LE with BOM and decode back cleanly.
	encoded := encodeUTF16LEWithBOM(xmlStr)
	if len(encoded) < 2 || encoded[0] != 0xFF || encoded[1] != 0xFE {
		t.Fatalf("expected UTF-16LE BOM")
	}
	decoded := decodeSchtasksXMLOutput(encoded)
	if decoded != xmlStr {
		t.Fatalf("UTF-16 round-trip mismatch")
	}

	if !taskXMLMatchesExecutable(decoded, exeWithSpaces) {
		t.Fatalf("expected taskXMLMatchesExecutable to match %q in:\n%s", exeWithSpaces, decoded)
	}
	if taskXMLMatchesExecutable(decoded, `C:\Users\Tyler\Documents\loupe-for-rex\bin\loupe.exe`) {
		t.Fatal("expected different exe path NOT to match")
	}
}
