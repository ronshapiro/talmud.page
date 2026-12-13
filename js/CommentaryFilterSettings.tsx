import * as React from "react";
import {CommentaryType} from "../commentaries";
import {books} from "./books";
import {useConfiguration} from "./context";
import {useIncrementer} from "./hooks";
import {isSiteLanguageHebrew} from "./settings";
import {
  applyCommentaryFilterConfig,
  COMMENTARY_HEADER_COLORS,
  CommentaryFilterConfig,
  CommentaryFilterScope,
  CommentaryHeaderColor,
  defaultCommentaryColor,
  deleteCommentaryFilterConfig,
  getConfigurableCommentaryTypes,
  getEffectiveCommentaryFilterConfig,
  hasBookCommentaryFilterConfig,
  loadCommentaryFilterConfig,
  materializeCommentaryFilterConfig,
  NewCommentaryBehavior,
  saveCommentaryFilterConfig,
} from "./commentaryFilter";

const {useEffect, useRef, useState} = React;

const RENDERER_LABELS: Record<string, {english: string; hebrew: string}> = {
  Talmud: {english: "Talmud", hebrew: "תלמוד בבלי"},
  Yerushalmi: {english: "Yerushalmi", hebrew: "תלמוד ירושלמי"},
  Tanakh: {english: "Tanakh", hebrew: "תנ״ך"},
  Mishna: {english: "Mishna", hebrew: "משנה"},
  MishnehTorah: {english: "Mishneh Torah", hebrew: "משנה תורה"},
  ShulchanArukh: {english: "Shulchan Arukh", hebrew: "שולחן ערוך"},
  PenineiHalacha: {english: "Peninei Halacha", hebrew: "פניני הלכה"},
  Liturgy: {english: "Liturgy", hebrew: "סידור"},
};

const COLOR_LABELS: Record<CommentaryHeaderColor, {english: string; hebrew: string}> = {
  orange: {english: "Orange", hebrew: "כתום"},
  blue: {english: "Blue", hebrew: "כחול"},
  purple: {english: "Purple", hebrew: "סגול"},
  gray: {english: "Gray", hebrew: "אפור"},
};

function colorCssVariable(color: CommentaryHeaderColor): string {
  if (color === "purple") return "var(--mesorat-hashas-purple)";
  return `var(--commentary-header-${color})`;
}

interface CommentaryFilterSettingsProps {
  expanded: boolean;
  onToggleExpanded: () => void;
  rerender: () => void;
}

/**
 * Expandable preference section for configuring commentary visibility, rendering order,
 * header color labels, new-commentary behavior, and renderer vs. current-book scope.
 */
export function CommentaryFilterSettings({
  expanded,
  onToggleExpanded,
  rerender,
}: CommentaryFilterSettingsProps): React.ReactElement {
  const context = useConfiguration();
  const isHebrew = isSiteLanguageHebrew();
  const [, forceLocalRerender] = useIncrementer();
  const rendererType = context.rendererType || "default";
  const {currentBook} = context;

  const configurableTypes: CommentaryType[] = getConfigurableCommentaryTypes(
    context.commentaryTypes ?? [],
    isHebrew,
    rendererType,
  );

  const initialEffective = getEffectiveCommentaryFilterConfig(rendererType, currentBook);
  const [editingScope, setEditingScope] = useState<CommentaryFilterScope>(initialEffective.scope);

  useEffect(() => {
    const hasBookOverride = (
      !!currentBook && hasBookCommentaryFilterConfig(rendererType, currentBook)
    );
    setEditingScope(hasBookOverride ? "book" : "renderer");
  }, [rendererType, currentBook]);

  const activeScope: CommentaryFilterScope = currentBook ? editingScope : "renderer";
  const scopeBook = activeScope === "book" ? currentBook : undefined;
  const savedConfig = loadCommentaryFilterConfig(rendererType, scopeBook);
  const resolvedItems = applyCommentaryFilterConfig(configurableTypes, savedConfig);
  const newCommentaryBehavior: NewCommentaryBehavior = savedConfig?.newCommentaryBehavior ?? "show";

  const effectiveResolved = applyCommentaryFilterConfig(
    configurableTypes,
    initialEffective.config,
  );
  const visibleCount = effectiveResolved.filter(item => item.visible).length;
  const totalCount = effectiveResolved.length;

  const rendererLabelObj = RENDERER_LABELS[rendererType];
  const rendererLabel = isHebrew
    ? (rendererLabelObj?.hebrew ?? rendererType)
    : (rendererLabelObj?.english ?? rendererType);
  const bookLabel = currentBook
    ? (isHebrew ? (books[currentBook]?.hebrewName ?? currentBook) : currentBook)
    : "";

  const bookOverrideExists = (
    !!currentBook && hasBookCommentaryFilterConfig(rendererType, currentBook)
  );

  const listRef = useRef<HTMLDivElement | null>(null);
  const [draggingEnglishName, setDraggingEnglishName] = useState<string | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const dragStateRef = useRef<{
    englishName: string;
    pointerId: number;
    startIndex: number;
    anchorClientY: number;
  } | null>(null);

  const updateConfig = (updater: (config: CommentaryFilterConfig) => CommentaryFilterConfig) => {
    const base = materializeCommentaryFilterConfig(configurableTypes, savedConfig);
    const updated = updater(base);
    saveCommentaryFilterConfig(updated, rendererType, scopeBook);
    forceLocalRerender();
    rerender();
  };

  const handleScopeChange = (nextScope: CommentaryFilterScope) => {
    if (nextScope === activeScope) return;
    if (
      nextScope === "book"
      && currentBook
      && !hasBookCommentaryFilterConfig(rendererType, currentBook)
    ) {
      const rendererConfig = loadCommentaryFilterConfig(rendererType);
      const materialized = materializeCommentaryFilterConfig(configurableTypes, rendererConfig);
      saveCommentaryFilterConfig(materialized, rendererType, currentBook);
      rerender();
    }
    setEditingScope(nextScope);
    forceLocalRerender();
  };

  const handleClearBookOverride = () => {
    if (!currentBook) return;
    deleteCommentaryFilterConfig(rendererType, currentBook);
    setEditingScope("renderer");
    forceLocalRerender();
    rerender();
  };

  const handleToggleVisible = (englishName: string) => {
    updateConfig(config => ({
      ...config,
      entries: config.entries.map(entry => (
        entry.englishName === englishName
          ? {...entry, visible: !entry.visible}
          : entry
      )),
    }));
  };

  const handleSetColor = (englishName: string, color: CommentaryHeaderColor, className: string) => {
    const defaultColor = defaultCommentaryColor(className);
    updateConfig(config => ({
      ...config,
      entries: config.entries.map(entry => {
        if (entry.englishName !== englishName) return entry;
        if (color === defaultColor) {
          return {englishName: entry.englishName, visible: entry.visible};
        }
        return {...entry, color};
      }),
    }));
  };

  const moveItem = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= resolvedItems.length) return;
    const targetEnglishName = resolvedItems[fromIndex].commentaryType.englishName;
    const destinationEnglishName = resolvedItems[toIndex].commentaryType.englishName;

    updateConfig(config => {
      const entries = [...config.entries];
      const sourceEntryIndex = entries.findIndex(entry => entry.englishName === targetEnglishName);
      const destEntryIndex = entries.findIndex(
        entry => entry.englishName === destinationEnglishName,
      );
      if (sourceEntryIndex === -1 || destEntryIndex === -1) return config;
      const [moved] = entries.splice(sourceEntryIndex, 1);
      entries.splice(destEntryIndex, 0, moved);
      return {...config, entries};
    });
  };

  const handleNewBehaviorChange = (behavior: NewCommentaryBehavior) => {
    updateConfig(config => ({
      ...config,
      newCommentaryBehavior: behavior,
    }));
  };

  const handleShowAll = (visible: boolean) => {
    updateConfig(config => ({
      ...config,
      entries: config.entries.map(entry => ({...entry, visible})),
    }));
  };

  const handleReset = () => {
    deleteCommentaryFilterConfig(rendererType, scopeBook);
    if (activeScope === "book") {
      setEditingScope("renderer");
    }
    forceLocalRerender();
    rerender();
  };

  const handleDragPointerDown = (
    event: React.PointerEvent<HTMLSpanElement>,
    englishName: string,
    index: number,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      englishName,
      pointerId: event.pointerId,
      startIndex: index,
      anchorClientY: event.clientY,
    };
    setDraggingEnglishName(englishName);
    setDragOffsetY(0);
  };

  const handleDragPointerMove = (event: React.PointerEvent<HTMLSpanElement>) => {
    const dragState = dragStateRef.current;
    if (!dragState || dragState.pointerId !== event.pointerId || !listRef.current) return;
    event.stopPropagation();

    const rows = Array.from(listRef.current.querySelectorAll<HTMLElement>(".commentary-filter-row"));
    if (rows.length === 0) return;

    const listRect = listRef.current.getBoundingClientRect();
    const {scrollTop} = listRef.current;
    let targetIndex = dragState.startIndex;
    for (let i = 0; i < rows.length; i++) {
      // Use layout offsetTop so the dragged row's own CSS transform doesn't skew midpoints.
      const midpoint = listRect.top + rows[i].offsetTop - scrollTop + rows[i].offsetHeight / 2;
      if (event.clientY < midpoint) {
        targetIndex = i;
        break;
      }
      targetIndex = i;
    }

    if (targetIndex !== dragState.startIndex) {
      const slotShift = rows[targetIndex].offsetTop - rows[dragState.startIndex].offsetTop;
      dragState.anchorClientY += slotShift;
      moveItem(dragState.startIndex, targetIndex);
      dragState.startIndex = targetIndex;
    }

    setDragOffsetY(event.clientY - dragState.anchorClientY);
  };

  const handleDragPointerEnd = (event: React.PointerEvent<HTMLSpanElement>) => {
    const dragState = dragStateRef.current;
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragStateRef.current = null;
    setDraggingEnglishName(null);
    setDragOffsetY(0);
  };

  const summaryText = isHebrew
    ? `מציג ${visibleCount} מתוך ${totalCount} מפרשים${bookOverrideExists ? ` • ${bookLabel}` : ""}`
    : `Showing ${visibleCount} of ${totalCount} commentaries${bookOverrideExists ? ` • ${bookLabel}` : ""}`;

  return (
    <div className="commentary-filter-settings" style={{padding: "10px"}}>
      <span style={{display: "block", fontSize: "20px", padding: "10px 0px"}}>
        {isHebrew ? "מפרשים" : "Commentaries"}
      </span>

      <div className="commentary-filter-summary-row">
        <span className="commentary-filter-summary-text">{summaryText}</span>
        <button
          type="button"
          className="commentary-filter-text-btn"
          aria-expanded={expanded}
          onClick={onToggleExpanded}>
          {expanded
            ? (isHebrew ? "כווץ" : "Collapse")
            : (isHebrew ? "התאמה אישית" : "Customize")}
        </button>
      </div>

      {expanded && (
        <div className="commentary-filter-controls">
          {currentBook && (
            <div className="commentary-filter-scope-row">
              <span>{isHebrew ? "היקף ההגדרות:" : "Apply settings to:"}</span>
              <div className="commentary-filter-pill-group" role="group" aria-label={isHebrew ? "היקף ההגדרות" : "Settings scope"}>
                <button
                  type="button"
                  className={`commentary-filter-pill${activeScope === "renderer" ? " is-active" : ""}`}
                  aria-pressed={activeScope === "renderer"}
                  onClick={() => handleScopeChange("renderer")}>
                  {isHebrew ? `כל ${rendererLabel}` : `All ${rendererLabel}`}
                </button>
                <button
                  type="button"
                  className={`commentary-filter-pill${activeScope === "book" ? " is-active" : ""}`}
                  aria-pressed={activeScope === "book"}
                  onClick={() => handleScopeChange("book")}>
                  {isHebrew ? `רק ${bookLabel}` : `Only ${bookLabel}`}
                </button>
              </div>
              {bookOverrideExists && (
                <button
                  type="button"
                  className="commentary-filter-text-btn"
                  onClick={handleClearBookOverride}>
                  {isHebrew ? `הסר התאמה ל${bookLabel}` : `Remove ${bookLabel} override`}
                </button>
              )}
            </div>
          )}

          <div className="commentary-filter-new-row">
            <span>{isHebrew ? "סוגי מפרשים חדשים:" : "New commentary types:"}</span>
            <div className="commentary-filter-pill-group" role="group" aria-label={isHebrew ? "סוגי מפרשים חדשים" : "New commentary types"}>
              <button
                type="button"
                className={`commentary-filter-pill${newCommentaryBehavior === "show" ? " is-active" : ""}`}
                aria-pressed={newCommentaryBehavior === "show"}
                onClick={() => handleNewBehaviorChange("show")}>
                {isHebrew ? "הצג אוטומטית" : "Auto-show"}
              </button>
              <button
                type="button"
                className={`commentary-filter-pill${newCommentaryBehavior === "hide" ? " is-active" : ""}`}
                aria-pressed={newCommentaryBehavior === "hide"}
                onClick={() => handleNewBehaviorChange("hide")}>
                {isHebrew ? "הסתר אוטומטית" : "Auto-hide"}
              </button>
            </div>
          </div>

          <div className="commentary-filter-actions-row">
            <div style={{display: "flex", gap: "6px"}}>
              <button
                type="button"
                className="commentary-filter-text-btn"
                onClick={() => handleShowAll(true)}>
                {isHebrew ? "הצג הכל" : "Show all"}
              </button>
              <button
                type="button"
                className="commentary-filter-text-btn"
                onClick={() => handleShowAll(false)}>
                {isHebrew ? "הסתר הכל" : "Hide all"}
              </button>
            </div>
            <button
              type="button"
              className="commentary-filter-text-btn"
              onClick={handleReset}>
              {isHebrew ? "איפוס לברירת מחדל" : "Reset to default"}
            </button>
          </div>

          <div className="commentary-filter-list" ref={listRef}>
            {resolvedItems.map((item, index) => {
              const {commentaryType, visible, color} = item;
              const isDragging = draggingEnglishName === commentaryType.englishName;
              const displayName = commentaryType.hebrewName;

              const checkboxId = `commentary-filter-checkbox-${index}`;
              const rowStyle = isDragging
                ? ({"--drag-offset-y": `${dragOffsetY}px`} as React.CSSProperties)
                : undefined;

              return (
                <div
                  key={commentaryType.englishName}
                  className={
                    `commentary-filter-row${!visible ? " is-hidden-commentary" : ""}`
                    + `${isDragging ? " is-dragging" : ""}`
                  }
                  style={rowStyle}
                  data-commentary-name={commentaryType.englishName}>
                  <span
                    className="commentary-filter-drag-handle material-icons"
                    role="presentation"
                    title={isHebrew ? "גרור לשינוי סדר" : "Drag to reorder"}
                    onPointerDown={event => (
                      handleDragPointerDown(event, commentaryType.englishName, index)
                    )}
                    onPointerMove={handleDragPointerMove}
                    onPointerUp={handleDragPointerEnd}
                    onPointerCancel={handleDragPointerEnd}
                    onTouchStart={event => event.stopPropagation()}>
                    drag_indicator
                  </span>

                  <label
                    className="commentary-filter-label"
                    htmlFor={checkboxId}
                    title={displayName}>
                    <input
                      id={checkboxId}
                      type="checkbox"
                      checked={visible}
                      onChange={() => handleToggleVisible(commentaryType.englishName)}
                    />
                    <span
                      className="commentary-filter-name"
                      style={{color: colorCssVariable(color)}}>
                      {displayName}
                    </span>
                  </label>

                  <div
                    className="commentary-filter-colors"
                    role="group"
                    aria-label={isHebrew ? `צבע עבור ${displayName}` : `Color for ${displayName}`}>
                    {COMMENTARY_HEADER_COLORS.map(swatchColor => {
                      const isSelected = color === swatchColor;
                      const swatchLabel = isHebrew
                        ? COLOR_LABELS[swatchColor].hebrew
                        : COLOR_LABELS[swatchColor].english;
                      return (
                        <button
                          key={swatchColor}
                          type="button"
                          className={`commentary-color-swatch swatch-${swatchColor}${isSelected ? " is-selected" : ""}`}
                          aria-label={swatchLabel}
                          aria-pressed={isSelected}
                          title={swatchLabel}
                          onClick={() => handleSetColor(
                            commentaryType.englishName,
                            swatchColor,
                            commentaryType.className,
                          )}
                        />
                      );
                    })}
                  </div>

                  <div className="commentary-filter-move-buttons">
                    <button
                      type="button"
                      className="commentary-filter-icon-btn"
                      disabled={index === 0}
                      aria-label={isHebrew ? `הזז ${displayName} למעלה` : `Move ${displayName} up`}
                      onClick={() => moveItem(index, index - 1)}>
                      <i className="material-icons" style={{fontSize: "18px"}}>arrow_upward</i>
                    </button>
                    <button
                      type="button"
                      className="commentary-filter-icon-btn"
                      disabled={index === resolvedItems.length - 1}
                      aria-label={isHebrew ? `הזז ${displayName} למטה` : `Move ${displayName} down`}
                      onClick={() => moveItem(index, index + 1)}>
                      <i className="material-icons" style={{fontSize: "18px"}}>arrow_downward</i>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
