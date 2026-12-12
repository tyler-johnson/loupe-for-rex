import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Folder,
  FolderOpen,
  Globe,
  Terminal,
} from "lucide-react";

interface FileIconProps {
  name: string;
  ext?: string;
  isDir?: boolean;
  isOpen?: boolean;
  className?: string;
}

export function FileIcon({ name, ext = "", isDir = false, isOpen = false, className = "w-4 h-4 shrink-0" }: FileIconProps) {
  if (isDir) {
    return isOpen ? (
      <FolderOpen className={`${className} text-[#7aa2f7]`} />
    ) : (
      <Folder className={`${className} text-[#738099]`} />
    );
  }

  const lowerExt = (ext || (name.includes(".") ? "." + name.split(".").pop() : "")).toLowerCase();

  switch (lowerExt) {
    case ".md":
    case ".mdx":
    case ".markdown":
      return <FileText className={`${className} text-[#7aa2f7]`} />;
    case ".html":
    case ".htm":
      return <Globe className={`${className} text-[#f08c55]`} />;
    case ".svg":
    case ".png":
    case ".jpg":
    case ".jpeg":
    case ".webp":
    case ".gif":
    case ".ico":
    case ".avif":
      return <FileImage className={`${className} text-[#c084fc]`} />;
    case ".pdf":
      return <FileType className={`${className} text-[#f87171]`} />;
    case ".mp4":
    case ".webm":
    case ".mov":
    case ".m4v":
    case ".ogv":
      return <FileVideo className={`${className} text-[#fb7185]`} />;
    case ".mp3":
    case ".wav":
    case ".ogg":
    case ".m4a":
    case ".flac":
      return <FileAudio className={`${className} text-[#34d399]`} />;
    case ".json":
    case ".jsonc":
      return <FileJson className={`${className} text-[#eab308]`} />;
    case ".ts":
    case ".tsx":
      return <FileCode2 className={`${className} text-[#60a5fa]`} />;
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return <FileCode2 className={`${className} text-[#facc15]`} />;
    case ".go":
      return <FileCode2 className={`${className} text-[#38bdf8]`} />;
    case ".rs":
      return <FileCode2 className={`${className} text-[#fb923c]`} />;
    case ".py":
      return <FileCode2 className={`${className} text-[#4ade80]`} />;
    case ".css":
    case ".scss":
    case ".less":
      return <FileCode2 className={`${className} text-[#a78bfa]`} />;
    case ".sh":
    case ".bash":
    case ".zsh":
    case ".ps1":
    case ".bat":
    case ".cmd":
      return <Terminal className={`${className} text-[#4ade80]`} />;
    case ".csv":
    case ".tsv":
      return <FileSpreadsheet className={`${className} text-[#34d399]`} />;
    case ".zip":
    case ".tar":
    case ".gz":
    case ".7z":
    case ".rar":
      return <FileArchive className={`${className} text-[#94a3b8]`} />;
    case ".yaml":
    case ".yml":
    case ".toml":
    case ".xml":
    case ".sql":
    case ".c":
    case ".cpp":
    case ".h":
    case ".hpp":
    case ".java":
    case ".rb":
    case ".lua":
      return <FileCode2 className={`${className} text-[#93c5fd]`} />;
    default:
      return <File className={`${className} text-[#7c8599]`} />;
  }
}
