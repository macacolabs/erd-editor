import { EditorClient } from "@/components/erd/EditorClient";

// Shared-link page `/d/<token>`: the editor reads the token from the URL.
export default function SharedDiagramPage() {
  return <EditorClient />;
}
