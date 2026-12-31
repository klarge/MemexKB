import { useState, useRef, useEffect, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { useLocation } from "wouter";
import {
  useGetArticle,
  useGetLogEntry,
  getGetLogEntryQueryKey,
  getGetArticleQueryKey,
  getGetArticleStatsQueryKey,
  useCreateArticle,
  useUpdateArticle,
  useUpdateArticleSlug,
  useListGroups,
  useListArticles,
  useListTags,
  getListTagsQueryKey,
  useListPolicySubjects,
} from "@workspace/api-client-react";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import {
  Loader2, ArrowLeft, Save, Image as ImageIcon, Link as LinkIcon,
  Bold, Italic, List, ListOrdered, Heading1, Heading2, Code, Quote,
  Table as TableIcon, LayoutTemplate, PanelRight, AlertTriangle,
  Check, CloudOff, RotateCcw, X, Workflow,
} from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useQuery } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";

import { useEditor, EditorContent, ReactNodeViewRenderer } from "@tiptap/react";
import StarterKit from "@/lib/editor-starter-kit";
import { OrderedListStyleSelect } from "@/components/ordered-list-style-select";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";

import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion";
import { WikilinkExtension, type WikilinkItem } from "@/lib/wikilink-extension";
import { WikilinkList, type WikilinkListHandle } from "@/lib/wikilink-list";
import { DiagramEditorDialog } from "@/components/diagram-editor-dialog";
import { ResizableImageView } from "@/lib/resizable-image";
import { InfoBoxExtension } from "@/lib/infobox-extension";
import { ImageMarkupDialog } from "@/components/image-markup-dialog";
import { markupImageId } from "@/lib/image-markup";
import { Citation, CitationSources } from "@/lib/citation-extension";
import { CitationTools } from "@/components/citation-tools";
import { AREA_BASE, AREA_KIND, KIND_AREA, KIND_LABEL, normalizeKind, type ContentArea } from "@/lib/content-paths";
import { flattenSubjects } from "@/lib/policy-subjects";
import { useSiteSettings } from "@/lib/site-settings";
import { ProcedureStepsEditor, cleanSteps, validateSteps, type StepDraft } from "@/components/procedure-steps-editor";
import { uploadArticleImage, uploadInlineDataImages } from "@/lib/article-image-upload";

const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        renderHTML: (attributes: Record<string, unknown>) => {
          if (!attributes.width) return {};
          return { width: String(attributes.width) };
        },
        parseHTML: (element: HTMLElement) => {
          const attr = element.getAttribute("width");
          if (attr) return parseInt(attr, 10) || null;
          const sw = element.style.width;
          return sw ? parseInt(sw, 10) || null : null;
        },
      },
      diagram: {
        default: null,
        renderHTML: (attributes: Record<string, unknown>) => (attributes.diagram === "drawio" ? { "data-diagram": "drawio" } : {}),
        parseHTML: (element: HTMLElement) => (element.getAttribute("data-diagram") === "drawio" ? "drawio" : null),
      },
      caption: {
        default: "",
        renderHTML: (attributes: Record<string, unknown>) => {
          const caption = typeof attributes.caption === "string" ? attributes.caption.trim() : "";
          return caption ? { "data-caption": caption } : {};
        },
        parseHTML: (element: HTMLElement) => element.getAttribute("data-caption") || "",
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageView);
  },
});

// ─── Autosave status indicator ────────────────────────────────────────────────

type AutosaveStatus = "idle" | "saving" | "saved" | "error";

function AutosaveChip({ status }: { status: AutosaveStatus }) {
  if (status === "idle") return null;
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground select-none">
      {status === "saving" && (
        <><Loader2 className="h-3 w-3 animate-spin" /> Saving…</>
      )}
      {status === "saved" && (
        <><Check className="h-3 w-3 text-green-500" /> Saved</>
      )}
      {status === "error" && (
        <><CloudOff className="h-3 w-3 text-destructive" /><span className="text-destructive">Autosave failed</span></>
      )}
    </span>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

function metaPayloadFor(kind: string, subject: number | null, steps: StepDraft[]): { policySubjectId?: number; procedureSteps?: StepDraft[] } {
  if (kind === "policy") return subject ? { policySubjectId: subject } : {};
  if (kind === "procedure" && validateSteps(steps) === null) return { procedureSteps: cleanSteps(steps) };
  return {};
}
function metaKeyFor(kind: string, subject: number | null, steps: StepDraft[]): string {
  return JSON.stringify(metaPayloadFor(kind, subject, steps));
}

function replaceEditorDataImages(
  editorInstance: { isDestroyed: boolean; state: { doc: { descendants: (cb: (node: { type: { name: string }; attrs: Record<string, unknown> }, pos: number) => void) => void }; tr: { setNodeMarkup: (pos: number, type: undefined, attrs: Record<string, unknown>) => unknown; setMeta: (key: string, value: unknown) => unknown } }; view: { dispatch: (tr: unknown) => void } },
  replacements: Map<string, string>,
  undoable = false,
): void {
  if (editorInstance.isDestroyed || replacements.size === 0) return;
  const { tr } = editorInstance.state;
  let changed = false;
  editorInstance.state.doc.descendants((node, pos) => {
    if (node.type.name === "image" && typeof node.attrs.src === "string") {
      const nextUrl = replacements.get(node.attrs.src);
      if (nextUrl) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: nextUrl });
        changed = true;
      }
    } else if (node.type.name === "infobox" && typeof node.attrs.image === "string") {
      const nextUrl = replacements.get(node.attrs.image);
      if (nextUrl) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, image: nextUrl });
        changed = true;
      }
    }
  });
  if (changed) {
    if (!undoable) tr.setMeta("addToHistory", false);
    editorInstance.view.dispatch(tr);
  }
}

export default function ArticleEdit({ params, area = "knowledge" }: { params?: { slug?: string; userId?: string; logSlug?: string; projectId?: string }; area?: ContentArea }) {
  const { slug, userId: userIdParam, logSlug, projectId: projectIdParam } = params || {};
  const projectId = Number(projectIdParam);
  const isProjectDocument = Number.isSafeInteger(projectId) && projectId > 0;
  const logOwnerId = Number(userIdParam);
  const isLogRoute = Number.isSafeInteger(logOwnerId) && logOwnerId > 0 && Boolean(logSlug);
  const isNew = !isLogRoute && (!slug || slug === "new");
  const searchParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const isLog = isLogRoute || (isNew && searchParams.get("log") === "1");
  const prefillTitle = isNew
    ? (isLog
        ? new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
        : searchParams.get("title") || "")
    : "";

  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const draftKey = isLog ? "memex-draft-log" : isProjectDocument ? `memex-draft-project-${projectId}` : area === "knowledge" ? "memex-draft-article" : `memex-draft-${area}-${user?.id ?? "signed-out"}`;

  const refreshLogLists = () => {
    queryClient.removeQueries({ queryKey: ["log-entries-home"] });
    void queryClient.invalidateQueries({ queryKey: ["log-entries"] });
  };

  const [title, setTitle] = useState(prefillTitle);
  const [selectedGroups, setSelectedGroups] = useState<number[]>([]);
  const [visibility, setVisibility] = useState<"personal" | "group" | "public">("personal");
  const [isStatic, setIsStatic] = useState(false);
  const [selectedTags, setSelectedTags] = useState<number[]>([]);
  const [policySubjectId, setPolicySubjectId] = useState<number | null>(null);
  const [steps, setSteps] = useState<StepDraft[]>([{ title: "", description: "" }]);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [isLogSaving, setIsLogSaving] = useState(false);
  const [isProjectSaving, setIsProjectSaving] = useState(false);
  const [slugDialogOpen, setSlugDialogOpen] = useState(false);
  const [slugDraft, setSlugDraft] = useState("");
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [imageSource, setImageSource] = useState<"upload" | "url">("upload");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState("");
  const [isImageUploading, setIsImageUploading] = useState(false);
  type DiagramTarget = { mode: "insert"; from: number; to: number } | { mode: "edit"; pos: number; src: string };
  const [diagramTarget, setDiagramTarget] = useState<DiagramTarget | null>(null);
  const diagramHoldRef = useRef(false);
  const imageSelectionRef = useRef<{ from: number; to: number } | null>(null);

  // ── Autosave state ──────────────────────────────────────────────────────────
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>("idle");
  const [draftBanner, setDraftBanner] = useState(false);

  // Refs so autosave timer always captures the latest values
  const titleRef = useRef(title);
  const groupsRef = useRef(selectedGroups);
  const tagsRef = useRef(selectedTags);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks what was last successfully saved to the server (existing articles)
  const lastSavedRef = useRef<{ title: string; content: string } | null>(null);
  const lastSavedMetaRef = useRef<string>("{}");
  const subjectRef = useRef<number | null>(null);
  const stepsRef = useRef<StepDraft[]>([]);
  // Prevents background query refreshes after autosave from replacing the
  // document the user is actively editing.
  const loadedArticleKeyRef = useRef<string | null>(null);
  // Draft content to apply once the editor is ready (new articles)
  const pendingDraftRef = useRef<string | null>(null);
  // Stable ref to the schedule function so editor.on('update') never goes stale
  const scheduleAutosaveRef = useRef<() => void>(() => {});

  // Keep refs current every render
  titleRef.current = title;
  subjectRef.current = policySubjectId;
  stepsRef.current = steps;
  groupsRef.current = selectedGroups;
  tagsRef.current = selectedTags;

  type TemplateOption = {
    id: number; name: string; content: string; kind?: string;
    procedureSteps?: StepDraft[];
    tags: { id: number; name: string; color: string }[];
  };
  const { data: allTemplates = [] } = useQuery<TemplateOption[]>({
    queryKey: ["templates", user?.id],
    queryFn: () => fetch("/api/templates", { credentials: "include" }).then((r) => r.json()),
  });
  const { data: siteSettings } = useSiteSettings();
  const { data: subjectsData = [] } = useListPolicySubjects({ query: { queryKey: ["/api/policy-subjects"] } });
  const subjectOptions = flattenSubjects(subjectsData);

  const { data: groupsData } = useListGroups();
  const { data: tagsData } = useListTags({ query: { queryKey: getListTagsQueryKey() } });
  // Limit to 100 most-recently-updated articles for wikilink autocomplete.
  // 500 was unnecessarily large and would be slow at scale.
  const { data: articlesData } = useListArticles({ limit: 100, sort: "updated_at", order: "desc", kind: "all" });

  const { data: regularArticle, isLoading: isLoadingArticle, isError: isArticleError } = useGetArticle(slug as string, {
    query: {
      enabled: !isNew && !isLogRoute && !!slug,
      queryKey: [...getGetArticleQueryKey(slug as string), user?.id],
      retry: false,
    },
  });
  const { data: logArticle, isLoading: isLoadingLog, isError: isLogError } = useGetLogEntry(logOwnerId, logSlug ?? "", {
    query: { enabled: isLogRoute, retry: false, queryKey: [...getGetLogEntryQueryKey(logOwnerId, logSlug ?? ""), user?.id] },
  });
  const article = isLogRoute ? logArticle : regularArticle;
  const articleSlug = article?.slug ?? slug;
  const kind = isNew ? AREA_KIND[area] : normalizeKind(article?.kind);
  const kindArea = KIND_AREA[kind];
  const templates = allTemplates.filter((t) => normalizeKind(t.kind) === kind);
  const articlePath = isLogRoute
    ? `/logs/${logOwnerId}/${logSlug}`
    : isProjectDocument
      ? `/projects/${projectId}/documents/${articleSlug}`
      : `${AREA_BASE[kindArea]}/${articleSlug}`;
  const editorArticleKey = isLogRoute
    ? `log:${logOwnerId}:${logSlug}`
    : `${isProjectDocument ? `project:${projectId}:` : "article:"}${articleSlug ?? ""}`;
  const canEditArticle = isNew || Boolean(article?.canEdit);

  // Canonical route redirect when a slug is opened under the wrong area.
  useEffect(() => {
    if (!isNew && article && !isLogRoute && !isProjectDocument && kindArea !== area) {
      setLocation(`${AREA_BASE[kindArea]}/${article.slug}/edit`, { replace: true });
    }
  }, [article, isNew, isLogRoute, isProjectDocument, kindArea, area, setLocation]);

  const createMutation = useCreateArticle();
  const updateMutation = useUpdateArticle();
  const updateSlugMutation = useUpdateArticleSlug();

  useEffect(() => {
    if (!isNew && article && !canEditArticle) {
      toast({ title: "Read-only article", description: "You do not have permission to edit this article.", variant: "destructive" });
      setLocation(articlePath, { replace: true });
    }
  }, [article, canEditArticle, isNew, articlePath, setLocation, toast]);

  const openSlugDialog = () => {
    setSlugDraft(article?.slug ?? slug ?? "");
    setSlugDialogOpen(true);
  };

  const saveSlug = () => {
    if (!slug) return;
    const nextSlug = slugDraft.trim();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(nextSlug) || nextSlug.length > 100) {
      toast({
        title: "Invalid URL",
        description: "Use lowercase letters, numbers, and single hyphens only.",
        variant: "destructive",
      });
      return;
    }
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    updateSlugMutation.mutate(
      { slug, data: { slug: nextSlug } },
      {
        onSuccess: async (data) => {
          await releaseLock();
          queryClient.invalidateQueries({ queryKey: getGetArticleQueryKey(slug) });
          queryClient.invalidateQueries({ queryKey: getGetArticleQueryKey(data.slug) });
          toast({
            title: "Article URL updated",
            description: data.rewrittenArticles
              ? `Updated links in ${data.rewrittenArticles} article${data.rewrittenArticles === 1 ? "" : "s"}.`
              : "No internal links needed updating.",
          });
          setSlugDialogOpen(false);
          queryClient.invalidateQueries({ queryKey: ["/api/articles"] });
          queryClient.invalidateQueries({ queryKey: ["home-search"] });
          setLocation(`${AREA_BASE[kindArea]}/${data.slug}`);
        },
        onError: (err) => {
          toast({
            title: "Could not update URL",
            description: err.message,
            variant: "destructive",
          });
        },
      },
    );
  };

  // ─── Edit lock ────────────────────────────────────────────────────────────────
  const [lockConflict, setLockConflict] = useState<{ userName: string } | null>(null);
  const lockReleasedRef = useRef(false);
  const lockAcquirePromiseRef = useRef<Promise<void> | null>(null);

  const releaseLock = useCallback(async () => {
    if (isNew || !articleSlug || lockReleasedRef.current) return;
    lockReleasedRef.current = true;
    try {
      // If the user leaves immediately, ensure a pending acquire cannot finish
      // after the release and recreate a stale self-lock.
      await lockAcquirePromiseRef.current;
      await fetch(`/api/articles/${articleSlug}/lock`, { method: "DELETE", credentials: "include" });
    } catch {
      // best-effort
    }
  }, [isNew, articleSlug]);

  useEffect(() => {
    if (isNew || !articleSlug || !canEditArticle) return;

    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const acquireLock = async () => {
      try {
        const res = await fetch(`/api/articles/${articleSlug}/lock`, {
          method: "PUT",
          credentials: "include",
        });
        if (res.status === 409) {
          const data = await res.json();
          setLockConflict({ userName: data.lockedBy?.userName ?? "Another user" });
        }
      } catch {
        // ignore network errors; don't block editing
      }
    };

    lockAcquirePromiseRef.current = acquireLock();
    heartbeatTimer = setInterval(() => {
      lockAcquirePromiseRef.current = acquireLock();
    }, 60_000);

    return () => {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      releaseLock();
    };
  }, [isNew, articleSlug, releaseLock, canEditArticle]);

  useEffect(() => {
    if (isNew || !articleSlug) return;
    const onUnload = () => {
      if (!lockReleasedRef.current) {
        fetch(`/api/articles/${articleSlug}/lock`, { method: "DELETE", credentials: "include", keepalive: true }).catch(() => {});
        lockReleasedRef.current = true;
      }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [isNew, articleSlug]);

  const handleBack = async () => {
    const destination = isLog
      ? (isLogRoute ? articlePath : "/log")
      : isNew
        ? (isProjectDocument ? `/projects/${projectId}` : "/")
        : articlePath;
    await releaseLock();
    setLocation(destination);
  };

  // ─── Wikilink items ref ───────────────────────────────────────────────────────
  const wikilinkItemsRef = useRef<WikilinkItem[]>([]);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  useEffect(() => {
    wikilinkItemsRef.current = (articlesData?.articles ?? []).map((a) => ({
      slug: a.slug,
      title: a.title,
      kind: a.kind,
    }));
  }, [articlesData]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false }),
      Placeholder.configure({ placeholder: "Write your article content here…" }),
      ResizableImage.configure({ inline: true, allowBase64: true }),
      Link.configure({ openOnClick: false }),

      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,

      InfoBoxExtension.configure({ markup: true }),
      Citation,
      CitationSources,

      WikilinkExtension.configure({
        suggestion: {
          items: ({ query }: { query: string }) => {
            const q = query.toLowerCase();
            return wikilinkItemsRef.current
              .filter((a) => a.title.toLowerCase().includes(q))
              .slice(0, 10);
          },
          render: () => {
            let container: HTMLElement;
            let root: ReturnType<typeof createRoot>;
            let componentRef: WikilinkListHandle | null = null;

            return {
              onStart(props: SuggestionProps<WikilinkItem>) {
                container = document.createElement("div");
                container.style.cssText =
                  "position: absolute; z-index: 9999; pointer-events: auto;";
                document.body.appendChild(container);
                const rect = props.clientRect?.();
                if (rect) {
                  container.style.top = `${rect.bottom + window.scrollY + 4}px`;
                  container.style.left = `${rect.left + window.scrollX}px`;
                }
                root = createRoot(container);
                root.render(
                  <WikilinkList
                    ref={(ref) => { componentRef = ref; }}
                    items={props.items}
                    command={props.command}
                  />,
                );
              },
              onUpdate(props: SuggestionProps<WikilinkItem>) {
                const rect = props.clientRect?.();
                if (rect && container) {
                  container.style.top = `${rect.bottom + window.scrollY + 4}px`;
                  container.style.left = `${rect.left + window.scrollX}px`;
                }
                root?.render(
                  <WikilinkList
                    ref={(ref) => { componentRef = ref; }}
                    items={props.items}
                    command={props.command}
                  />,
                );
              },
              onKeyDown({ event }: SuggestionKeyDownProps) {
                return componentRef?.onKeyDown(event) ?? false;
              },
              onExit() {
                root?.unmount();
                container?.remove();
              },
            };
          },
        },
      }),
    ],
    content: article?.content || "",
    editorProps: {
      attributes: {
        class:
          "prose prose-stone dark:prose-invert max-w-none focus:outline-none min-h-[500px] p-4 border rounded-md bg-card",
      },
      handlePaste: (view, event) => {
        const items = Array.from(event.clipboardData?.items || []);
        const imageFiles: File[] = [];
        for (const item of items) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) imageFiles.push(file);
          }
        }
        if (imageFiles.length === 0) {
          for (const file of Array.from(event.clipboardData?.files || [])) {
            if (file.type.startsWith("image/")) imageFiles.push(file);
          }
        }
        if (imageFiles.length > 0) {
          event.preventDefault();
          void (async () => {
            for (const file of imageFiles) {
              try {
                const url = await uploadArticleImage(file);
                const { schema } = view.state;
                const node = schema.nodes.image.create({ src: url });
                const tr = view.state.tr.replaceSelectionWith(node);
                view.dispatch(tr);
              } catch (error) {
                toast({
                  title: "Image upload failed",
                  description: error instanceof Error ? error.message : "Please try again.",
                  variant: "destructive",
                });
              }
            }
          })();
          return true;
        }
        const pastedHtml = event.clipboardData?.getData("text/html") ?? "";
        if (pastedHtml.includes("data:image/")) {
          window.setTimeout(() => {
            const currentEditor = editorRef.current;
            if (!currentEditor || currentEditor.isDestroyed) return;
            void uploadInlineDataImages(currentEditor.getHTML())
              .then(({ replacements }) => {
                replaceEditorDataImages(currentEditor as never, replacements);
              })
              .catch((error) => {
                toast({
                  title: "Image upload failed",
                  description: error instanceof Error ? error.message : "Please try again.",
                  variant: "destructive",
                });
              });
          }, 0);
        }
        return false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const imageFiles = Array.from(event.dataTransfer?.files || []).filter((file) =>
          file.type.startsWith("image/"),
        );
        if (imageFiles.length === 0) return false;
        event.preventDefault();
        const dropCoords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        let insertPos = dropCoords?.pos ?? view.state.selection.from;
        void (async () => {
          for (const file of imageFiles) {
            try {
              const url = await uploadArticleImage(file);
              const { schema } = view.state;
              const node = schema.nodes.image.create({ src: url });
              const boundedPos = Math.min(insertPos, view.state.doc.content.size);
              const tr = view.state.tr.insert(boundedPos, node);
              view.dispatch(tr);
              insertPos = boundedPos + node.nodeSize;
            } catch (error) {
              toast({
                title: "Image upload failed",
                description: error instanceof Error ? error.message : "Please try again.",
                variant: "destructive",
              });
            }
          }
        })();
        return true;
      },
    },
  });

  const [markupSrc, setMarkupSrc] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ editor: unknown; src: string }>).detail;
      if (detail.editor === editorRef.current) setMarkupSrc(detail.src);
    };
    window.addEventListener("lexikon:markup-image", open);
    return () => window.removeEventListener("lexikon:markup-image", open);
  }, []);

  const applyMarkup = ({ src, url, replacedIds }: { src: string; url: string; replacedIds: number[] }) => {
    if (!editor) return;
    // A redaction must not be undoable; plain shapes can be.
    replaceEditorDataImages(editor as never, new Map([[src, url]]), replacedIds.length === 0);
  };

  // ─── Load article into form ────────────────────────────────────────────────
  editorRef.current = editor;
  useEffect(() => {
    if (!article || isNew || !editor || loadedArticleKeyRef.current === editorArticleKey) return;

    loadedArticleKeyRef.current = editorArticleKey;
    setTitle(article.title);
    setSelectedGroups(article.groups?.map((g) => g.id) || []);
    setVisibility(article.visibility ?? (article.groups?.length ? "group" : "personal"));
    setIsStatic(article.isStatic ?? false);
    setSelectedTags(article.tags?.map((t) => t.id) || []);
    setPolicySubjectId(article.policySubjectId ?? null);
    setSteps(article.procedureSteps?.length ? article.procedureSteps.map((x) => ({ title: x.title, description: x.description })) : [{ title: "", description: "" }]);
    if (editor.getHTML() !== article.content) {
      // Pass false as emitUpdate so this programmatic load does NOT fire
      // the editor's "update" event and accidentally schedule an autosave.
      editor.commands.setContent(article.content, { emitUpdate: false });
    }
    // Seed lastSavedRef with the *normalized* HTML that Tiptap produces,
    // not the raw string from the server — they can differ in whitespace /
    // attribute ordering, which would cause the diff check to think content
    // changed and trigger a spurious save on first open.
    lastSavedRef.current = { title: article.title, content: editor.getHTML() };
    lastSavedMetaRef.current = metaKeyFor(
      normalizeKind(article.kind),
      article.policySubjectId ?? null,
      (article.procedureSteps ?? []).map((x) => ({ title: x.title, description: x.description })),
    );
  }, [article, isNew, editor, editorArticleKey]);

  // ─── Draft restore (new articles) ─────────────────────────────────────────
  useEffect(() => {
    if (!isNew) return;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw) as { title?: string; content?: string; policySubjectId?: number | null; procedureSteps?: StepDraft[] };
      const hasContent = draft.title?.trim() || (draft.content && draft.content !== "<p></p>") || draft.policySubjectId || draft.procedureSteps?.some((x) => x.title?.trim() || x.description?.trim());
      if (!hasContent) return;
      if (draft.title) setTitle(draft.title);
      if (kind === "policy" && draft.policySubjectId) setPolicySubjectId(draft.policySubjectId);
      if (kind === "procedure" && Array.isArray(draft.procedureSteps) && draft.procedureSteps.length) {
        setSteps(draft.procedureSteps.map((x) => ({ title: String(x.title ?? ""), description: String(x.description ?? "") })));
      }
      if (draft.content) pendingDraftRef.current = draft.content;
      setDraftBanner(true);
    } catch {
      localStorage.removeItem(draftKey);
    }
  }, [isNew, draftKey, kind]);

  // Apply the area's default template to NEW documents only (skipped when a draft exists).
  const defaultAppliedRef = useRef(false);
  const defaultTemplateId = kind === "policy" ? siteSettings?.policyTemplateId : kind === "procedure" ? siteSettings?.procedureTemplateId : null;
  useEffect(() => {
    if (!isNew || isLog || isProjectDocument || kind === "knowledge" || defaultAppliedRef.current) return;
    if (!editor || !defaultTemplateId || !siteSettings) return;
    if (pendingDraftRef.current || draftBanner) { defaultAppliedRef.current = true; return; }
    const t = allTemplates.find((x) => x.id === defaultTemplateId);
    if (!t) return;
    defaultAppliedRef.current = true;
    // Never clobber work the user already started while the template was loading.
    const stepsPristine = stepsRef.current.every((x) => !x.title.trim() && !x.description.trim());
    if (!editor.isEmpty || titleRef.current.trim() || !stepsPristine || subjectRef.current) return;
    editor.commands.setContent(t.content || "", { emitUpdate: false });
    if (t.procedureSteps?.length) setSteps(t.procedureSteps.map((x) => ({ title: x.title, description: x.description })));
    if (t.tags?.length) setSelectedTags((prev) => Array.from(new Set([...prev, ...t.tags.map((g) => g.id)])));
  }, [isNew, isLog, isProjectDocument, kind, editor, defaultTemplateId, siteSettings, allTemplates, draftBanner]);

  // Apply pending draft content once the editor is ready
  useEffect(() => {
    if (!editor || !pendingDraftRef.current) return;
    editor.commands.setContent(pendingDraftRef.current);
    pendingDraftRef.current = null;
  }, [editor]);

  // ─── Autosave: existing articles ──────────────────────────────────────────
  const scheduleAutosave = useCallback(() => {
    if (isNew || !articleSlug || !editor || !canEditArticle) return;
    if (diagramHoldRef.current) return;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);

    autosaveTimerRef.current = setTimeout(async () => {
      if (diagramHoldRef.current) return;
      if (!lastSavedRef.current) return;

      const currentTitle = titleRef.current.trim();
      const currentContent = editor.getHTML();

      if (!currentTitle) return;
      const metaPayload = metaPayloadFor(kind, subjectRef.current, stepsRef.current);
      const metaKey = JSON.stringify(metaPayload);
      const metaDirty = Object.keys(metaPayload).length > 0 && metaKey !== lastSavedMetaRef.current;
      if (
        currentTitle === lastSavedRef.current.title &&
        currentContent === lastSavedRef.current.content &&
        !metaDirty
      ) return;

      setAutosaveStatus("saving");
      try {
        const promoted = await uploadInlineDataImages(currentContent);
        const contentToSave = promoted.html;
        if (promoted.replacements.size > 0) {
          replaceEditorDataImages(editor as never, promoted.replacements);
        }
        const res = await fetch(`/api/articles/${articleSlug}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            saveMode: "autosave",
            title: currentTitle,
            content: contentToSave,
            groupIds: isLog || isProjectDocument ? undefined : groupsRef.current,
             visibility: isLog || isProjectDocument ? undefined : visibility,
            tagIds: tagsRef.current,
            ...(metaDirty ? metaPayload : {}),
          }),
        });
        if (!res.ok) throw new Error("autosave failed");
        const savedArticle = await res.json();
        lastSavedRef.current = { title: currentTitle, content: contentToSave };
        if (metaDirty) lastSavedMetaRef.current = metaKey;
        setAutosaveStatus("saved");
        // Keep other views in sync without refetching the article being edited.
        // A refetch here can arrive while the user has typed more characters,
        // causing the load effect to replace their newer local document.
        queryClient.setQueryData(getGetArticleQueryKey(articleSlug), savedArticle);
        queryClient.invalidateQueries({ queryKey: ["/api/articles"] });
        queryClient.invalidateQueries({ queryKey: ["article-versions", articleSlug] });
        queryClient.invalidateQueries({ queryKey: ["article-version", articleSlug] });
      } catch {
        setAutosaveStatus("error");
      }
    }, 3000);
  }, [isNew, articleSlug, editor, queryClient, visibility, isLog, isProjectDocument, canEditArticle, kind]);

  // ─── Autosave: new articles → localStorage ────────────────────────────────
  const scheduleDraftSave = useCallback(() => {
    if (!isNew || !editor) return;
    if (diagramHoldRef.current) return;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);

    autosaveTimerRef.current = setTimeout(() => {
      if (diagramHoldRef.current) return;
      const currentTitle = titleRef.current;
      const currentContent = editor.getHTML();
      const stepsBlank = stepsRef.current.every((x) => !x.title.trim() && !x.description.trim());
      const isEmpty = !currentTitle.trim() && currentContent === "<p></p>" && stepsBlank && !subjectRef.current;
      if (isEmpty) return;
      try {
        localStorage.setItem(draftKey, JSON.stringify({
          title: currentTitle,
          content: currentContent,
          policySubjectId: subjectRef.current,
          procedureSteps: stepsRef.current,
        }));
        setAutosaveStatus("saved");
      } catch {
        // storage quota — silently ignore
      }
    }, 3000);
  }, [isNew, editor, draftKey]);

  // Keep the ref current (avoids stale closures in editor.on)
  scheduleAutosaveRef.current = isNew ? scheduleDraftSave : scheduleAutosave;

  // ─── Diagram editor ───────────────────────────────────────────────────────
  const openInsertDiagram = () => {
    if (!editor || !canEditArticle) return;
    const { from, to } = editor.state.selection;
    diagramHoldRef.current = true;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    setDiagramTarget({ mode: "insert", from, to });
  };
  useEffect(() => {
    if (!editor || !canEditArticle) return;
    const onEdit = (e: Event) => {
      const d = (e as CustomEvent<{ editor: unknown; pos: number; src: string }>).detail;
      if (!d || d.editor !== editor || typeof d.pos !== "number" || typeof d.src !== "string") return;
      diagramHoldRef.current = true;
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
      setDiagramTarget({ mode: "edit", pos: d.pos, src: d.src });
    };
    window.addEventListener("lexikon:edit-diagram", onEdit);
    return () => window.removeEventListener("lexikon:edit-diagram", onEdit);
  }, [editor, canEditArticle]);

  const closeDiagram = () => {
    diagramHoldRef.current = false;
    setDiagramTarget(null);
    // Resume the existing debounce for unrelated edits, without calling the
    // article Save handler or applying any changes from the diagram frame.
    scheduleAutosaveRef.current();
  };
  const applyDiagram = (url: string) => {
    const target = diagramTarget;
    diagramHoldRef.current = false;
    setDiagramTarget(null);
    if (!editor || !target) return;
    const doc = editor.state.doc;
    if (target.mode === "edit") {
      let pos: number | null = null;
      const at = target.pos <= doc.content.size ? doc.nodeAt(target.pos) : null;
      if (at?.type.name === "image" && at.attrs.src === target.src) pos = target.pos;
      else doc.descendants((n, p) => {
        if (pos === null && n.type.name === "image" && n.attrs.src === target.src) pos = p;
        return pos === null;
      });
      if (pos !== null) {
        const old = doc.nodeAt(pos)!;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...old.attrs, src: url, diagram: "drawio" }));
        editor.commands.focus();
        return;
      }
      toast({ title: "Original image moved", description: "The diagram was inserted at the cursor instead." });
    }
    const max = doc.content.size;
    const from = target.mode === "insert" ? Math.min(target.from, max) : editor.state.selection.from;
    const to = target.mode === "insert" ? Math.min(target.to, max) : editor.state.selection.to;
    editor.chain().focus().setTextSelection({ from, to }).setImage({ src: url, diagram: "drawio" } as never).run();
  };

  // Wire up editor → autosave
  useEffect(() => {
    if (!editor) return;
    const handler = () => scheduleAutosaveRef.current();
    editor.on("update", handler);
    return () => {
      editor.off("update", handler);
    };
  }, [editor]);

  // Wire up title change → autosave (for existing articles)
  useEffect(() => {
    if (!lastSavedRef.current) return; // article not loaded yet
    scheduleAutosave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);

  // Structured fields (category, steps) schedule the same save path as content.
  useEffect(() => {
    if (!isNew && !lastSavedRef.current) return;
    scheduleAutosaveRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policySubjectId, steps]);

  // Warn before leaving with structured edits that autosave cannot persist yet.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isNew || kind !== "procedure" || !lastSavedRef.current) return;
      const dirty = JSON.stringify(cleanSteps(stepsRef.current)) !== JSON.stringify(cleanSteps(JSON.parse(lastSavedMetaRef.current).procedureSteps ?? []));
      if (dirty) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isNew, kind]);

  // Wire up title change → draft save (for new articles)
  useEffect(() => {
    if (!isNew) return;
    scheduleDraftSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, isNew]);

  // Fade "saved" chip back to idle after 3 s
  useEffect(() => {
    if (autosaveStatus !== "saved") return;
    const t = setTimeout(() => setAutosaveStatus("idle"), 3000);
    return () => clearTimeout(t);
  }, [autosaveStatus]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
  }, []);

  // ─── Manual save ─────────────────────────────────────────────────────────
  const handleSave = async () => {
    if (!canEditArticle) return;
    if (!title.trim()) {
      toast({ title: "Title required", variant: "destructive" });
      return;
    }
    // Cancel any pending autosave
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);

    let content = editor?.getHTML() || "";
    if (content.includes("data:image/")) {
      try {
        const promoted = await uploadInlineDataImages(content);
        content = promoted.html;
        if (editor && promoted.replacements.size > 0) {
          replaceEditorDataImages(editor as never, promoted.replacements);
        }
      } catch (error) {
        toast({
          title: "Image upload failed",
          description: error instanceof Error ? error.message : "Could not upload embedded images.",
          variant: "destructive",
        });
        return;
      }
    }

    if (kind === "policy" && !policySubjectId) {
      toast({ title: "Category required", description: "Choose a category for this policy.", variant: "destructive" });
      return;
    }
    if (kind === "procedure") {
      const problem = validateSteps(steps);
      if (problem) {
        toast({ title: "Steps incomplete", description: problem, variant: "destructive" });
        return;
      }
    }
    const kindFields = kind === "policy"
      ? { policySubjectId }
      : kind === "procedure"
        ? { procedureSteps: cleanSteps(steps) }
        : {};

    if (isNew && isLog) {
      setIsLogSaving(true);
      try {
        const res = await fetch("/api/articles", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ title, content, groupIds: selectedGroups, tagIds: selectedTags, isLogEntry: true }),
        });
        if (!res.ok) {
          const err = await res.json();
          toast({ title: "Failed to create", description: err.error, variant: "destructive" });
          return;
        }
        const data = await res.json() as { slug: string; logSlug?: string | null; logOwnerId?: number | null };
        localStorage.removeItem(draftKey);
        toast({ title: "Log entry created" });
        if (!data.logSlug || !data.logOwnerId) throw new Error("The server did not return the new log URL");
        refreshLogLists();
        setLocation(`/logs/${data.logOwnerId}/${data.logSlug}`);
      } catch {
        toast({ title: "Network error", variant: "destructive" });
      } finally {
        setIsLogSaving(false);
      }
      return;
    }

    if (isNew && isProjectDocument) {
      setIsProjectSaving(true);
      try {
        const res = await fetch(`/api/projects/${projectId}/documents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ title, content, tagIds: selectedTags }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: "Failed to create document" }));
          toast({ title: "Failed to create document", description: err.error, variant: "destructive" });
          return;
        }
        const data = await res.json() as { slug: string };
        localStorage.removeItem(draftKey);
        toast({ title: "Document created" });
        setLocation(`/projects/${projectId}/documents/${data.slug}`);
      } catch {
        toast({ title: "Network error", variant: "destructive" });
      } finally {
        setIsProjectSaving(false);
      }
      return;
    }

    if (isNew) {
      createMutation.mutate(
        { data: { ...kindFields, kind, title, content, groupIds: isLog ? undefined : selectedGroups, visibility: isLog ? undefined : visibility, isStatic: isLog ? undefined : isStatic, tagIds: selectedTags } },
        {
          onSuccess: (data) => {
            localStorage.removeItem(draftKey);
            queryClient.invalidateQueries({ queryKey: getGetArticleStatsQueryKey() });
            queryClient.invalidateQueries({ queryKey: ["/api/articles"] });
            queryClient.invalidateQueries({ queryKey: ["home-search"] });
            toast({ title: `${KIND_LABEL[kind]} created` });
            setLocation(`${AREA_BASE[KIND_AREA[normalizeKind(data.kind ?? kind)]]}/${data.slug}`);
          },
          onError: (err) => {
            toast({ title: "Failed to create", description: err.message, variant: "destructive" });
          },
        },
      );
    } else if (articleSlug) {
      updateMutation.mutate(
        { slug: articleSlug, data: { ...kindFields, title, content, groupIds: isLog || isProjectDocument ? undefined : selectedGroups, visibility: isLog || isProjectDocument ? undefined : visibility, isStatic: isLog || isProjectDocument ? undefined : isStatic, tagIds: selectedTags } },
        {
          onSuccess: async (data) => {
            lastSavedRef.current = { title, content };
            lastSavedMetaRef.current = JSON.stringify(metaPayloadFor(kind, policySubjectId, steps));
            setAutosaveStatus("idle");
            queryClient.invalidateQueries({ queryKey: getGetArticleQueryKey(articleSlug) });
            queryClient.invalidateQueries({ queryKey: getGetArticleStatsQueryKey() });
            queryClient.invalidateQueries({ queryKey: ["/api/articles"] });
            queryClient.invalidateQueries({ queryKey: ["home-search"] });
            queryClient.invalidateQueries({ queryKey: ["article-versions", articleSlug] });
            queryClient.invalidateQueries({ queryKey: ["article-version", articleSlug] });
            if (isLogRoute) refreshLogLists();
            toast({ title: "Article updated" });
            await releaseLock();
            setLocation(isLogRoute || isProjectDocument ? articlePath : `${AREA_BASE[kindArea]}/${data.slug}`);
          },
          onError: (err) => {
            toast({ title: "Failed to update", description: err.message, variant: "destructive" });
          },
        },
      );
    }
  };

  const insertImage = (src: string) => {
    if (!editor) return;
    const selection = imageSelectionRef.current;
    const chain = editor.chain().focus();
    if (selection) chain.setTextSelection(selection);
    chain.setImage({ src }).run();
    setImageDialogOpen(false);
    setImageFile(null);
    setImageUrl("");
  };

  const handleInsertImage = async () => {
    if (!editor) return;
    if (imageSource === "url") {
      const src = imageUrl.trim();
      try {
        if (!src.startsWith("/") || src.startsWith("//")) {
          const url = new URL(src);
          if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Invalid protocol");
        }
      } catch {
        toast({ title: "Enter a valid image URL", variant: "destructive" });
        return;
      }
      insertImage(src);
      return;
    }

    if (!imageFile) return;

    setIsImageUploading(true);
    try {
      const url = await uploadArticleImage(imageFile);
      insertImage(url);
    } catch (error) {
      toast({ title: "Image upload failed", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setIsImageUploading(false);
    }
  };

  const toggleGroup = (id: number) => {
    setSelectedGroups((prev) => (prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id]));
  };

  if (!isNew && (isLoadingArticle || isLoadingLog)) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="animate-spin text-primary" />
      </div>
    );
  }

  if (!isNew && (isArticleError || isLogError || !article)) {
    return (
      <div className="rounded-lg border border-dashed p-12 text-center">
        <h2 className="text-xl font-semibold">Article not found</h2>
        <p className="mt-2 text-muted-foreground">This article does not exist or you do not have access to edit it.</p>
        <Button className="mt-4" variant="outline" onClick={() => setLocation(AREA_BASE[area])}>
          Back to {area}
        </Button>
      </div>
    );
  }

  const isPending = isLogSaving || isProjectSaving || createMutation.isPending || updateMutation.isPending;

  return (
    <div className="space-y-6 pb-20">
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          onClick={handleBack}
          aria-label="Back"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h1 className="text-2xl font-bold">
          {isLog ? "Create Log Entry" : isNew ? (isProjectDocument ? "Create Document" : kind === "knowledge" ? "Create Article" : `Create ${KIND_LABEL[kind]}`) : isProjectDocument ? "Edit Document" : kind === "knowledge" ? "Edit Article" : `Edit ${KIND_LABEL[kind]}`}
        </h1>
        <div className="flex-1" />
        <AutosaveChip status={autosaveStatus} />
        <Button onClick={handleSave} disabled={isPending} data-testid="button-save-article">
          {isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
          Save
        </Button>
      </div>

      {/* Draft restored banner */}
      {draftBanner && (
        <div className="flex items-center gap-3 rounded-md border border-blue-300 bg-blue-50 dark:bg-blue-950/30 dark:border-blue-700 px-4 py-3 text-sm text-blue-800 dark:text-blue-300">
          <RotateCcw className="h-4 w-4 shrink-0 text-blue-500" />
          <span>Your unsaved draft has been restored. Save to keep it permanently.</span>
          <button
            type="button"
            onClick={() => {
              localStorage.removeItem(draftKey);
              setDraftBanner(false);
            }}
            className="ml-auto text-blue-500 hover:text-blue-700 dark:hover:text-blue-200"
            aria-label="Dismiss and discard draft"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {lockConflict && (
        <div className="flex items-center gap-3 rounded-md border border-yellow-400 bg-yellow-50 dark:bg-yellow-950/30 dark:border-yellow-700 px-4 py-3 text-sm text-yellow-800 dark:text-yellow-300">
          <AlertTriangle className="h-4 w-4 shrink-0 text-yellow-500" />
          <span>
            <strong>{lockConflict.userName}</strong> is currently editing this article. Your changes may conflict.
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto h-7 text-yellow-700 dark:text-yellow-300 hover:bg-yellow-100 dark:hover:bg-yellow-900"
            onClick={() => setLocation(articlePath)}
          >
            View read-only
          </Button>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-6">
        <div className="flex-1 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="title" className="text-base">Article Title</Label>
              {!isNew && !isLog && !isProjectDocument && user?.role === "admin" && (
                <Button type="button" variant="outline" size="sm" onClick={openSlugDialog}>
                  Edit URL
                </Button>
              )}
            </div>
            <Input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Documentation Policy"
              className="text-lg font-medium py-6"
              data-testid="input-article-title"
            />
            {!isNew && (
              <p className="text-xs text-muted-foreground">
                URL: <span className="font-mono">{articlePath}</span>
              </p>
            )}
          </div>

          <Dialog open={slugDialogOpen} onOpenChange={setSlugDialogOpen}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle>Edit article URL</DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <DialogDescription>
                  This updates all internal bracket links that point to this article. The old URL will stop working.
                </DialogDescription>
                <div className="space-y-2">
                  <Label htmlFor="article-slug">URL ending</Label>
                  <div className="flex items-center rounded-md border border-input bg-muted/40 px-3">
                    <span className="text-sm text-muted-foreground">{AREA_BASE[kindArea]}/</span>
                    <Input
                      id="article-slug"
                      value={slugDraft}
                      onChange={(event) => setSlugDraft(event.target.value)}
                      className="border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">Lowercase letters, numbers, and hyphens only.</p>
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setSlugDialogOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="button" onClick={saveSlug} disabled={updateSlugMutation.isPending}>
                    {updateSlugMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Update URL
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          <div className="space-y-2">
            <Label className="text-base">{kind === "procedure" ? "Description" : "Content"}</Label>

            {editor && (
              <div className="border border-border rounded-md bg-card overflow-hidden sticky top-0 z-10 shadow-sm mb-2 flex items-center p-1 gap-0.5 flex-wrap">
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleBold().run()} className={editor.isActive("bold") ? "bg-muted" : ""}><Bold className="h-4 w-4" /></Button>
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleItalic().run()} className={editor.isActive("italic") ? "bg-muted" : ""}><Italic className="h-4 w-4" /></Button>
                <div className="w-px h-6 bg-border mx-0.5" />
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className={editor.isActive("heading", { level: 1 }) ? "bg-muted" : ""}><Heading1 className="h-4 w-4" /></Button>
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={editor.isActive("heading", { level: 2 }) ? "bg-muted" : ""}><Heading2 className="h-4 w-4" /></Button>
                <div className="w-px h-6 bg-border mx-0.5" />
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleBulletList().run()} className={editor.isActive("bulletList") ? "bg-muted" : ""}><List className="h-4 w-4" /></Button>
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleOrderedList().run()} className={editor.isActive("orderedList") ? "bg-muted" : ""}><ListOrdered className="h-4 w-4" /></Button>
                <OrderedListStyleSelect editor={editor} />
                <div className="w-px h-6 bg-border mx-0.5" />
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleBlockquote().run()} className={editor.isActive("blockquote") ? "bg-muted" : ""}><Quote className="h-4 w-4" /></Button>
                <Button variant="ghost" size="sm" onClick={() => editor.chain().focus().toggleCodeBlock().run()} className={editor.isActive("codeBlock") ? "bg-muted" : ""}><Code className="h-4 w-4" /></Button>
                <div className="w-px h-6 bg-border mx-0.5" />
                <Button variant="ghost" size="sm" onClick={() => {
                  const url = window.prompt("URL");
                  if (url) editor.chain().focus().setLink({ href: url }).run();
                }} className={editor.isActive("link") ? "bg-muted" : ""}><LinkIcon className="h-4 w-4" /></Button>
                <Button type="button" variant="ghost" size="sm" title="Insert Draw.IO diagram" aria-label="Insert Draw.IO diagram" onClick={openInsertDiagram} data-testid="button-insert-diagram"><Workflow className="h-4 w-4" aria-hidden="true" /></Button>
                <ImageMarkupDialog src={markupSrc} onClose={() => setMarkupSrc(null)} onSaved={applyMarkup} />
                <DiagramEditorDialog
                  open={diagramTarget !== null}
                  source={diagramTarget?.mode === "edit" ? diagramTarget.src : null}
                  onClose={closeDiagram}
                  onApply={applyDiagram}
                />
                <Dialog open={imageDialogOpen} onOpenChange={(open) => { if (!isImageUploading) setImageDialogOpen(open); }}>
                  <Button type="button" variant="ghost" size="sm" title="Add image" aria-label="Add image" onClick={() => {
                    const { from, to } = editor.state.selection;
                    imageSelectionRef.current = { from, to };
                    setImageSource("upload");
                    setImageFile(null);
                    setImageUrl("");
                    setImageDialogOpen(true);
                  }}><ImageIcon className="h-4 w-4" /></Button>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Add image</DialogTitle>
                      <DialogDescription>Upload an image from your computer or add one by URL.</DialogDescription>
                    </DialogHeader>
                    <form onSubmit={(event) => { event.preventDefault(); void handleInsertImage(); }} className="space-y-4">
                      <div className="flex gap-2" role="group" aria-label="Image source">
                        <Button type="button" size="sm" variant={imageSource === "upload" ? "default" : "outline"} onClick={() => setImageSource("upload")} disabled={isImageUploading}>Upload from computer</Button>
                        <Button type="button" size="sm" variant={imageSource === "url" ? "default" : "outline"} onClick={() => setImageSource("url")} disabled={isImageUploading}>Image URL</Button>
                      </div>
                      {imageSource === "upload" ? (
                        <div className="space-y-2">
                          <Label htmlFor="article-image-file">Choose image</Label>
                          <Input id="article-image-file" type="file" accept="image/jpeg,image/png,image/gif,image/webp" onChange={(event) => setImageFile(event.target.files?.[0] ?? null)} disabled={isImageUploading} />
                          <p className="text-xs text-muted-foreground">JPEG, PNG, GIF or WebP. Maximum 10 MB.</p>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <Label htmlFor="article-image-url">Image URL</Label>
                          <Input id="article-image-url" type="text" value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} placeholder="https://example.com/image.jpg" />
                        </div>
                      )}
                      <div className="flex justify-end gap-2">
                        <Button type="button" variant="outline" onClick={() => setImageDialogOpen(false)} disabled={isImageUploading}>Cancel</Button>
                        <Button type="submit" disabled={isImageUploading || (imageSource === "upload" ? !imageFile : !imageUrl.trim())}>
                          {isImageUploading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                          {imageSource === "upload" ? "Upload and insert" : "Insert image"}
                        </Button>
                      </div>
                    </form>
                  </DialogContent>
                </Dialog>
                <div className="w-px h-6 bg-border mx-0.5" />
                <Button
                  variant="ghost"
                  size="sm"
                  title="Insert table"
                  onClick={() =>
                    editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
                  }
                >
                  <TableIcon className="h-4 w-4" />
                </Button>
                {editor.isActive("table") && (
                  <>
                    <Button variant="ghost" size="sm" title="Add column before" onClick={() => editor.chain().focus().addColumnBefore().run()} className="text-xs px-2">+col▶</Button>
                    <Button variant="ghost" size="sm" title="Add row below" onClick={() => editor.chain().focus().addRowAfter().run()} className="text-xs px-2">+row▼</Button>
                    <Button variant="ghost" size="sm" title="Delete column" onClick={() => editor.chain().focus().deleteColumn().run()} className="text-xs px-2 text-destructive">−col</Button>
                    <Button variant="ghost" size="sm" title="Delete row" onClick={() => editor.chain().focus().deleteRow().run()} className="text-xs px-2 text-destructive">−row</Button>
                  </>
                )}
                <div className="w-px h-6 bg-border mx-0.5" />
                <Button
                  variant="ghost"
                  size="sm"
                  title="Insert infobox"
                  onClick={() =>
                    editor.chain().focus().insertContent({
                      type: "infobox",
                      attrs: {
                        title: "",
                        rows: JSON.stringify([
                          { label: "", value: "" },
                          { label: "", value: "" },
                          { label: "", value: "" },
                        ]),
                      },
                    }).run()
                  }
                >
                  <PanelRight className="h-4 w-4" />
                </Button>
                {templates.length > 0 && (
                  <>
                    <div className="w-px h-6 bg-border mx-0.5" />
                    <Button
                      variant="ghost"
                      size="sm"
                      title="Insert template"
                      onClick={() => setTemplateDialogOpen(true)}
                    >
                      <LayoutTemplate className="h-4 w-4" />
                    </Button>
                  </>
                )}
                <CitationTools editor={editor} />
              </div>
            )}

            <Dialog open={templateDialogOpen} onOpenChange={setTemplateDialogOpen}>
              <DialogContent className="max-w-lg">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <LayoutTemplate className="h-5 w-5" /> Insert Template
                  </DialogTitle>
                </DialogHeader>
                <p className="text-sm text-muted-foreground -mt-1">
                  Choose a template to insert at the current cursor position.
                </p>
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {templates.map((t) => (
                    <button
                      key={t.id}
                      className="w-full text-left rounded-md border border-border px-4 py-3 hover:bg-muted transition-colors"
                      onClick={() => {
                        editor?.chain().focus().insertContent(t.content).run();
                        if (kind === "procedure" && t.procedureSteps?.length) {
                          setSteps(t.procedureSteps.map((x) => ({ title: x.title, description: x.description })));
                        }
                        if (t.tags?.length) {
                          setSelectedTags((prev) => {
                            const next = [...prev];
                            for (const tag of t.tags) {
                              if (!next.includes(tag.id)) next.push(tag.id);
                            }
                            return next;
                          });
                        }
                        setTemplateDialogOpen(false);
                      }}
                    >
                      <p className="font-medium text-sm">{t.name}</p>
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                        {t.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}
                      </p>
                    </button>
                  ))}
                </div>
              </DialogContent>
            </Dialog>

            <EditorContent editor={editor} />
          </div>

          {kind === "procedure" && (
            <ProcedureStepsEditor steps={steps} onChange={setSteps} />
          )}
        </div>

        <div className="w-full lg:w-72 shrink-0 space-y-6">
          <Card>
            <CardContent className="p-4 space-y-4">
              {kind === "policy" && (
                <div>
                  <Label htmlFor="policy-subject" className="mb-2 block">Category</Label>
                  <select
                    id="policy-subject"
                    value={policySubjectId ?? ""}
                    onChange={(e) => setPolicySubjectId(e.target.value ? Number(e.target.value) : null)}
                    className="flex h-9 w-full border border-input bg-transparent px-3 py-1 text-sm"
                    data-testid="select-policy-subject"
                  >
                    <option value="">Select a category</option>
                    {subjectOptions.map((n) => (
                      <option key={n.subject.id} value={n.subject.id}>
                        {`${"\u00a0\u00a0".repeat(n.depth)}${n.subject.name}`}
                      </option>
                    ))}
                  </select>
                  {subjectOptions.length === 0 && (
                    <p className="text-xs text-muted-foreground mt-2">
                      No categories exist yet. An administrator can add them under Customization.
                    </p>
                  )}
                </div>
              )}
              {tagsData && tagsData.length > 0 && (
                <div>
                  <Label className="mb-2 block">Tags</Label>
                  <div className="flex flex-wrap gap-2">
                    {tagsData.map((tag) => {
                      const selected = selectedTags.includes(tag.id);
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() =>
                            setSelectedTags((prev) =>
                              selected ? prev.filter((id) => id !== tag.id) : [...prev, tag.id],
                            )
                          }
                          className="rounded-full px-3 py-1 text-xs font-medium border transition-all"
                          style={
                            selected
                              ? { backgroundColor: tag.color, color: "#fff", borderColor: tag.color }
                              : { backgroundColor: "transparent", color: tag.color, borderColor: tag.color }
                          }
                        >
                          {tag.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {!isProjectDocument && (
              <div>
                <Label className="mb-2 block">Visibility</Label>
                <p className="text-xs text-muted-foreground mb-3">
                  Personal is only you and administrators. Public is visible to every signed-in user.
                </p>
                <div className="grid grid-cols-3 gap-1 mb-4" role="group" aria-label="Article visibility">
                  {(["personal", "group", "public"] as const).map((option) => (
                    <Button key={option} type="button" size="sm" variant={visibility === option ? "default" : "outline"} onClick={() => {
                      setVisibility(option);
                      if (option !== "group") setSelectedGroups([]);
                    }}>
                      {option[0].toUpperCase() + option.slice(1)}
                    </Button>
                  ))}
                </div>
                {visibility === "group" && (
                <div className="space-y-2">
                  {groupsData?.map((group) => (
                    <div key={group.id} className="flex items-center space-x-2">
                      <input
                        type="checkbox"
                        id={`group-${group.id}`}
                        checked={selectedGroups.includes(group.id)}
                        onChange={() => toggleGroup(group.id)}
                        className="rounded border-border text-primary focus:ring-primary h-4 w-4"
                      />
                      <label
                        htmlFor={`group-${group.id}`}
                        className="text-sm font-medium leading-none cursor-pointer"
                      >
                        {group.name}
                      </label>
                    </div>
                  ))}
                </div>
                )}
              </div>
              )}
              {!isLog && !isProjectDocument && (
                <label className="flex items-start gap-3 cursor-pointer border-t pt-4">
                  <input
                    type="checkbox"
                    checked={isStatic}
                    onChange={(e) => setIsStatic(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span>
                    <span className="block text-sm font-medium">Static article</span>
                    <span className="block text-xs text-muted-foreground mt-1">Does not need future review. Excluded from Needs Review after you save.</span>
                  </span>
                </label>
              )}
              {isProjectDocument && (
                <div>
                  <Label className="mb-2 block">Project access</Label>
                  <p className="text-xs text-muted-foreground">
                    This document is shared with everyone who can access this project.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <Label className="mb-2 block">Editor Tips</Label>
              <ul className="text-xs text-muted-foreground space-y-2 list-disc pl-4">
                <li>Type <kbd className="bg-muted px-1 rounded border">[[</kbd> to link to another article with autocomplete.</li>
                <li>You can paste or drag and drop images directly into the editor.</li>
                <li>Drag the corner handle of any image to resize it.</li>
                <li>Use "Mark up" on an image to add shapes, blur or redact.</li>
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
