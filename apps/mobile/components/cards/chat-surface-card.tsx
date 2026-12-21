import type { ChatSurface } from "@g-bot/contracts";
import { chatSurfaceLayout } from "@g-bot/contracts";
import { Text, useWindowDimensions, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";

export function ChatSurfaceCard({ surface }: { surface: ChatSurface }) {
  const tokens = useMobileTokens();
  const { fontScale } = useWindowDimensions();
  const { items, horizontal } = chatSurfaceLayout(surface);
  return (
    <View
      style={{
        alignSelf: "stretch",
        flexDirection: horizontal ? "row" : "column",
        flexWrap: "wrap",
        gap: 8,
      }}
    >
      {items.map((item) => (
        <View
          key={item.id}
          style={{
            ...(horizontal ? { flexGrow: 1, flexShrink: 1, flexBasis: 200 * fontScale } : {}),
            maxWidth: "100%",
            backgroundColor: tokens.muted,
            padding: 12,
            borderRadius: 16,
          }}
        >
          <Text selectable style={{ color: tokens.foreground, fontSize: 16 }}>
            {item.text}
          </Text>
        </View>
      ))}
    </View>
  );
}
