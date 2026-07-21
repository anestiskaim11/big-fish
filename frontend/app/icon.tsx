import { ImageResponse } from "next/og";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

/** Tab favicon: fish emoji on transparent canvas (fallback to light gray if OG flattens alpha). */
export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "transparent",
          fontSize: 22,
          lineHeight: 1,
        }}
      >
        🐟
      </div>
    ),
    { ...size },
  );
}
