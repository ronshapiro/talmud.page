/* eslint-disable react/jsx-one-expression-per-line, react/jsx-closing-tag-location */
import * as React from "react";
import {v4 as newUuid} from "uuid";
import SwipeableViews from "react-swipeable-views";
import { virtualize } from "react-swipeable-views-utils";
import {upgradeElement} from "./componentHandler";
import {useHtmlRef, useUpdateDisplayTheme, useIncrementer} from "./hooks";
import {LocalStorageInt} from "./localStorage";
import {snackbars} from "./snackbar";
import {useConfiguration} from "./context";
import {getCustomThemes, deleteCustomTheme, CustomTheme} from "./CustomThemes";
import {ThemeEditor} from "./ThemeEditor";
import {CommentaryFilterSettings} from "./CommentaryFilterSettings";
import {
  darkModePreference,
  debugSelectionPreference,
  disablePrecachingPreference,
  expandEnglishByDefaultPreference,
  hideGemaraTranslationByDefaultPreference,
  ignoreLocalCachePreference,
  isSiteLanguageHebrew,
  keyboardShortcutsPreference,
  languageOptionPreference,
  layoutOptionPreference,
  offlineModePreference,
  Preference,
  preferredVersionPreference,
  rashiTosafotHebrewPreference,
  showAlternateVersionsPreference,
  showPageMetadataPreference,
  showTranslationButtonPreference,
  SiteLanguage,
  translationOptionPreference,
  TrueFalse,
  wrapTranslationsPreference,
} from "./settings";

const VirtualizeSwipeableViews = virtualize(SwipeableViews);
const {
  useEffect,
  useMemo,
  useState,
} = React;


interface Item<T extends string = string> {
  value: T;
  displayText: string;
  displayTextHebrew: string;
  onEdit?: () => void;
  onDelete?: () => void;
}

interface PreferenceSectionParams<T extends string> {
  title: string | React.ReactElement;
  titleHebrew: string | React.ReactElement;
  items: Item<T>[];
  preference: Preference<T>;
  rerender: () => any;
  ignoreInHebrew?: true;
  extraItems?: React.ReactElement[];
}

interface PreferenceItemParams<T extends string> {
  item: Item<T>;
  preference: Preference<T>;
  rerender: () => any;
}

function PreferenceItem<T extends string>({
  item,
  preference,
  rerender,
}: PreferenceItemParams<T>) {
  const {value, displayText, displayTextHebrew, onEdit, onDelete} = item;
  const elementId = useMemo(newUuid, []);
  const isChecked = value === preference.get();
  const labelRef = useHtmlRef<HTMLLabelElement>();
  const inputRef = useHtmlRef<HTMLInputElement>();
  const onChanged = () => {
    // The DOM only ever hands back a plain string, but it can only be one of this radio
    // group's own `value`s, which are all valid `T` -- see `items` above.
    const maybeNewValue = inputRef.current!.value as T;
    if (maybeNewValue !== preference.get()) {
      preference.set(maybeNewValue);
      rerender();
    }
  };
  useEffect(() => upgradeElement(labelRef.current));
  return (
    <div style={{display: "flex", alignItems: "center"}}>
      <label className="mdl-radio mdl-js-radio mdl-js-ripple-effect" ref={labelRef} htmlFor={elementId} style={{flexGrow: 1}}>
        <input
          ref={inputRef}
          checked={isChecked}
          onChange={() => onChanged()}
          type="radio"
          value={value}
          id={elementId}
          className="mdl-radio__button" />
        <span className="mdl-radio__label">{isSiteLanguageHebrew() ? displayTextHebrew : displayText}</span>
      </label>
      {onEdit && (
        <button
          className="mdl-button mdl-js-button mdl-button--icon"
          style={{margin: 0, padding: 0, width: "32px", height: "32px", minWidth: "32px"}}
          onClick={() => onEdit()}>
          <i className="material-icons" style={{fontSize: "20px"}}>edit</i>
        </button>
      )}
      {onDelete && (
        <button
          className="mdl-button mdl-js-button mdl-button--icon"
          style={{margin: 0, padding: 0, width: "32px", height: "32px", minWidth: "32px"}}
          onClick={() => onDelete()}>
          <i className="material-icons" style={{fontSize: "20px"}}>delete</i>
        </button>
      )}
    </div>
  );
}

function PreferenceSection<T extends string>({
  title,
  titleHebrew,
  items,
  preference,
  rerender,
  extraItems,
}: PreferenceSectionParams<T>) {
  return (
    <div style={{padding: "10px"}}>
      <span style={{display: "block", fontSize: "20px", padding: "10px 0px"}}>
        {isSiteLanguageHebrew() ? titleHebrew : title}
      </span>
      {items.map((item, i) => (
        <PreferenceItem
          item={item}
          key={i.toString()}
          preference={preference}
          rerender={rerender}
        />
      ))}
      {extraItems}
    </div>
  );
}

interface RerenderViewParams {
  rerender: () => any;
}

interface SlideRendererParams {
  index: number;
  key: any;
}

function copyEnglishText<T extends string>(item: Omit<Item<T>, "displayTextHebrew">): Item<T> {
  return {...item, displayTextHebrew: item.displayText};
}

const STANDARD_YES_TRUE_NO_FALSE: Item<TrueFalse>[] = [
  {value: "true", displayText: "Yes", displayTextHebrew: "כן"},
  {value: "false", displayText: "No", displayTextHebrew: "לא"},
];

export type Version = {hebrew: string, english: string};

function defaultVersion(versionStorageKey: string): Item {
  if (versionStorageKey === "Talmud") {
    return {
      value: "default",
      displayText: "Punctuated and Vocalized by Sefaria (Default)",
      displayTextHebrew: "מנוקד על ידי ספריא (ברירת מחדל)",
    };
  }
  if (versionStorageKey === "Yerushalmi") {
    return {
      value: "default",
      displayText: "Guggenheimer — Vocalized (Default)",
      displayTextHebrew: "גוגנהיימר — מנוקד (ברירת מחדל)",
    };
  }
  if (versionStorageKey === "Tanakh") {
    return {
      value: "default",
      displayText: "Vocalized with Trope (Default)",
      displayTextHebrew: "מנוקד עם טעמי המקרא (ברירת מחדל)",
    };
  }

  return {
    value: "default",
    displayText: "Default",
    displayTextHebrew: "ברירת מחדל",
  };
}

function preferenceOptions(
  rerender: () => any,
  pageRerender: () => any,
  versions: Version[],
  versionStorageKey: string,
  openThemeEditor: (theme?: CustomTheme) => void,
  commentariesExpanded: boolean,
  onToggleCommentariesExpanded: () => void,
): React.ReactElement[] {
  const customThemes = getCustomThemes();
  const displayItems: Item[] = [
    {value: "true", displayText: "Dark Mode", displayTextHebrew: "כהה"},
    {value: "gray", displayText: "Gray Mode", displayTextHebrew: "אפור"},
    {value: "false", displayText: "Light Mode", displayTextHebrew: "בהיר"},
  ];

  for (const theme of customThemes) {
    displayItems.push({
      value: theme.name,
      displayText: theme.name,
      displayTextHebrew: theme.name,
      onEdit: () => openThemeEditor(theme),
      onDelete: () => {
        deleteCustomTheme(theme.name);
        rerender();
      },
    });
  }

  const createNewThemeItem = (
    <div
      key="create-new-theme"
      style={{display: "flex", alignItems: "center", marginLeft: "-11px"}}
    >
      <button
        className="mdl-button mdl-js-button mdl-button--icon"
        onClick={() => openThemeEditor()}>
        <i className="material-icons">add_circle_outline</i>
      </button>
      <span style={{flexGrow: 1}}>Create new</span>
    </div>
  );

  const allOptions = [
    // Note: It's important that this is the first option so that there are no ignoreInHebrew
    // options before it. Otherwise, the swipe index could get mangled when switching languages.
    // See also resetOtherLanguageIndex(). It's also used in displayLanguageOption
    <PreferenceSection
      title="Display Language // שפת האתר"
      titleHebrew="שפת האתר // Display Language"
      items={[
        copyEnglishText({value: SiteLanguage.Hebrew, displayText: "עברית (לא  רוצה אנגלית אף פעם)"}),
        copyEnglishText(
          {value: SiteLanguage.Mix, displayText: "Mix: I can do Hebrew, but sometimes want English"}),
        copyEnglishText({value: SiteLanguage.English, displayText: "English"}),
      ]}
      rerender={rerender}
      preference={languageOptionPreference} />,
    <PreferenceSection
      title="Translation"
      titleHebrew=""
      ignoreInHebrew
      items={[
        copyEnglishText({value: "english-side-by-side", displayText: "English (side-by-side)"}),
        copyEnglishText({value: "both", displayText: "English & Hebrew (expandable)"}),
        copyEnglishText({value: "just-hebrew", displayText: "Hebrew (expandable)"}),
      ]}
      rerender={rerender}
      preference={translationOptionPreference} />,
    <PreferenceSection
      title="Layout"
      titleHebrew="פריסת הטקסט"
      items={[
        {value: "by-segment", displayText: "Default", displayTextHebrew: "ברירת מחדל"},
        {
          value: "compact",
          displayText: "Compact (segments of Sugyot are combined until double-tap)",
          displayTextHebrew: "קומפקטי: (משפטים בסוגיות מאוחדות עד לחיצה כפולה)",
        },
      ]}
      rerender={rerender}
      preference={layoutOptionPreference} />,
    <PreferenceSection
      title="Display"
      titleHebrew="תצוגה"
      items={displayItems}
      rerender={rerender}
      preference={darkModePreference}
      extraItems={[createNewThemeItem]} />,
    <PreferenceSection
      title="Rashi & Tosafot Hebrew text"
      titleHebrew="נוסח עברית של רש״י ותוספות"
      items={[
        {
          value: "punctuated-only",
          displayText: "Punctuated only (default)",
          displayTextHebrew: "מפוסק בלבד (ברירת מחדל)",
        },
        {
          value: "vilna",
          displayText: "Vilna",
          displayTextHebrew: "וילנא",
        },
        {
          value: "punctuated-expanded",
          displayText: "Punctuated with abbreviations expanded",
          displayTextHebrew: "מפוסק עם פתיחת ראשי תיבות",
        },
      ]}
      rerender={rerender}
      preference={rashiTosafotHebrewPreference} />,

    <PreferenceSection
      ignoreInHebrew
      title={
        <span>
          Hide Gemara translation by default <br />
          <small>(only relevant if Translation is set to English & Hebrew (expandable))</small>
        </span>
      }
      titleHebrew=""
      items={[
        copyEnglishText({value: "false", displayText: "No"}),
        copyEnglishText({value: "true", displayText: "Yes (double click the Hebrew Steinsaltz to show)"}),
      ]}
      rerender={rerender}
      preference={hideGemaraTranslationByDefaultPreference} />,
    <PreferenceSection
      ignoreInHebrew
      title="Wrap translations around the main text"
      titleHebrew=""
      items={STANDARD_YES_TRUE_NO_FALSE}
      rerender={rerender}
      preference={wrapTranslationsPreference} />,
    <PreferenceSection
      ignoreInHebrew
      title={
        <span>
          Show Translation Button<br />
          <small>
            (translation is always available by double-clicking the &quot;Hebrew&quot;)
          </small>
        </span>
      }
      titleHebrew=""
      items={[
        copyEnglishText({value: "yes", displayText: "Yes"}),
        copyEnglishText({value: "no", displayText: "No"}),
      ]}
      rerender={rerender}
      preference={showTranslationButtonPreference} />,
    <PreferenceSection
      ignoreInHebrew
      title={
        <span>
          Expand English translations by default<br />
          <small>
            (instead of double clicking to expand the translation when it is longer than the
            Hebrew. Requires refreshing the page.)
          </small>
        </span>
      }
      titleHebrew=""
      items={STANDARD_YES_TRUE_NO_FALSE}
      rerender={rerender}
      preference={expandEnglishByDefaultPreference} />,
    <PreferenceSection
      title="Show page metadata"
      titleHebrew="הצג מטא דאטה לפי דף"
      items={STANDARD_YES_TRUE_NO_FALSE}
      rerender={rerender}
      preference={showPageMetadataPreference} />,
    <PreferenceSection
      title={
        <span>Enable offline mode<br /><small>(beta, recommended only when needed)</small></span>
      }
      titleHebrew={
        <span>אפשר מצב אופליין<br /><small>(בטא, מומלץ רק במידת הצורך)</small></span>
      }
      items={STANDARD_YES_TRUE_NO_FALSE}
      rerender={rerender}
      preference={offlineModePreference} />,
    <PreferenceSection
      title={
        <span>Enable keyboard shortcuts mode<br /><small>(beta)</small></span>
      }
      titleHebrew={
        <span>אפשר קיצורי מקלדת<br /><small>(בטא)</small></span>
      }
      items={STANDARD_YES_TRUE_NO_FALSE}
      rerender={rerender}
      preference={keyboardShortcutsPreference} />,
    <PreferenceSection
      title={
        <span>Debug selection bugs<br /><small>(aah!)</small></span>
      }
      titleHebrew={
        <span>Debug selection bugs<br /><small>(aah!)</small></span>
      }
      items={STANDARD_YES_TRUE_NO_FALSE}
      rerender={rerender}
      preference={debugSelectionPreference} />,
    <CommentaryFilterSettings
      expanded={commentariesExpanded}
      onToggleExpanded={onToggleCommentariesExpanded}
      rerender={pageRerender} />,
  ];
  if (window.location.host.startsWith("localhost")) {
    allOptions.push(
      <PreferenceSection
        title="Disable client-side API caching"
        titleHebrew="Disable client-side API caching"
        items={STANDARD_YES_TRUE_NO_FALSE}
        rerender={rerender}
        preference={ignoreLocalCachePreference} />,
      <PreferenceSection
        title="Disable next/previous page precaching"
        titleHebrew="Disable next/previous page precaching"
        items={STANDARD_YES_TRUE_NO_FALSE}
        rerender={rerender}
        preference={disablePrecachingPreference} />,
    );
  }

  if (versions && versions.length > 0) {
    const versionItems = versions.map(version => {
      return {
        value: version.english,
        displayText: version.english,
        displayTextHebrew: version.hebrew,
      };
    });

    versionItems.unshift(defaultVersion(versionStorageKey));
    allOptions.splice(
      2, 0,
      <PreferenceSection
        title="Preferred Version"
        titleHebrew="גרסה מעודפת"
        items={versionItems}
        rerender={rerender}
        preference={preferredVersionPreference(versionStorageKey)} />,
      <PreferenceSection
        title="Show alternate versions"
        titleHebrew="הצג גרסאות אחרות"
        items={STANDARD_YES_TRUE_NO_FALSE}
        rerender={rerender}
        preference={showAlternateVersionsPreference} />,
    );
  }
  return isSiteLanguageHebrew()
    ? allOptions.filter(option => !option.props.ignoreInHebrew)
    : allOptions;
}

export function Preferences({rerender: originalRerender}: RerenderViewParams): React.ReactElement {
  const [rerenderCounter, rerender] = useIncrementer();
  const combinedRerender = () => {
    rerender();
    originalRerender();
  };
  const context = useConfiguration();
  const [editingTheme, setEditingTheme] = useState<CustomTheme | undefined | null>(null);
  const [commentariesExpanded, setCommentariesExpanded] = useState(false);

  const options = preferenceOptions(
    combinedRerender,
    originalRerender,
    context.versions ? context.versions() : [],
    context.rendererType,
    (theme) => setEditingTheme(theme || undefined),
    commentariesExpanded,
    () => {
      setCommentariesExpanded(previous => !previous);
      rerender();
    });

  useUpdateDisplayTheme();

  const preferencesIndex = new LocalStorageInt("preferencesIndex");
  const englishIndexState = useState(preferencesIndex.get() || 0);
  const hebrewIndexState = useState(preferencesIndex.get() || 0);
  const [currentIndex, setIndexPrivate] = (
    isSiteLanguageHebrew() ? hebrewIndexState : englishIndexState);
  const resetOtherLanguageIndex = () => (
    isSiteLanguageHebrew() ? englishIndexState : hebrewIndexState)[1](1);
  const setIndex = (newIndex: number) => {
    setCommentariesExpanded(false);
    resetOtherLanguageIndex();
    setIndexPrivate(newIndex);
    preferencesIndex.set(newIndex % options.length);
  };
  const direction = isSiteLanguageHebrew() ? "rtl" : "ltr";
  const axis = isSiteLanguageHebrew() ? "x-reverse" : "x";
  function slideRenderer({index, key}: SlideRendererParams) {
    const component = options[index % options.length];
    const goPrevious = () => setIndex(index === 0 ? options.length - 1 : index - 1);
    const goNext = () => setIndex(index + 1);
    return <div key={key} style={{display: "flex", maxWidth: "100%"}}>
      <button
        className="mdl-button mdl-js-button mdl-button--icon mdl-button"
        style={{flexShrink: 0}}
        onClick={isSiteLanguageHebrew() ? goNext : goPrevious}>
        <i className="material-icons">chevron_left</i>
      </button>
      <div style={{flexGrow: 1, minWidth: 0, overflow: "hidden", direction}}>
        {component}
      </div>
      <button
        className="mdl-button mdl-js-button mdl-button--icon mdl-button"
        style={{flexShrink: 0}}
        onClick={isSiteLanguageHebrew() ? goPrevious : goNext}>
        <i className="material-icons">chevron_right</i>
      </button>
    </div>;
  }

  const [show, setShowing] = useState(false);
  (window as any).showPreferences = () => setShowing(true);
  (window as any).togglePreferences = () => setShowing(x => !x);
  const elements = [
    <button
      id="showSettings"
      key="showSettings"
      className="mdl-button mdl-js-button mdl-button--icon"
      onClick={() => setShowing(x => !x)}>
      <i className="material-icons">settings</i>
    </button>,
  ];
  if (show) {
    snackbars.preferencesNudge.dismissButtonImpl();
    elements.push(
      <div id="preferences-container" key="preferences-container" dir={direction}>
        <button
          id="closePreferences"
          className="mdl-button mdl-js-button mdl-button--icon"
          aria-label="Close settings"
          onClick={() => setShowing(false)}>
          <i className="material-icons">close</i>
        </button>
        {editingTheme !== null && (
          <ThemeEditor
            initialTheme={editingTheme}
            onClose={() => setEditingTheme(null)}
            onSave={combinedRerender}
          />
        )}
        <VirtualizeSwipeableViews
          key={`${isSiteLanguageHebrew() ? "heb" : "eng"}_${rerenderCounter}`}
          axis={axis}
          slideRenderer={slideRenderer}
          index={currentIndex}
          onChangeIndex={setIndex}
          animateHeight />
      </div>,
    );
  }
  return <>{elements}</>;
}

interface LanguageChooserParams extends RerenderViewParams {
  children: React.ReactElement;
  padding: string;
}
export function LanguageChooser({
  rerender,
  children,
  padding,
}: LanguageChooserParams): React.ReactElement {
  const setSubmitted = useState(false)[1];
  const shouldShow = localStorage.needsToPickLanguage;
  const onClick = () => {
    delete localStorage.needsToPickLanguage;
    setSubmitted(true);
  };

  if (!shouldShow) {
    return children;
  }
  // TODO(versions): what about a Shas chooser?
  const option = preferenceOptions(rerender, rerender, [], "", () => {}, false, () => {})[0];
  const buttonClasses = (
    "mdl-button mdl-js-button mdl-button--raised mdl-js-ripple-effect mdl-button--colored");
  return (
    <div style={{padding}}>
      <h1>ברוכים הבאים! Welcome!</h1>
      {option}
      <button className={buttonClasses} onClick={onClick}>Enter // כניסה </button>
    </div>
  );
}
