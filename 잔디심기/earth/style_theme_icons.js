export function addMountainPeakIcon(map, iconId, fillColor, haloColor) {
    if (map.hasImage(iconId)) return;

    const canvas = document.createElement("canvas");
    canvas.width = 30;
    canvas.height = 30;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create the mountain icon canvas.");

    context.scale(2, 2);
    const mountainPath = new Path2D("m7.5 2c-0.3 0-0.4 0.2-0.6 0.4l-5.8 9.5c-0.1 0.1-0.1 0.3-0.1 0.4 0 0.5 0.4 0.7 0.7 0.7h11.6c0.4 0 0.7-0.2 0.7-0.7 0-0.2 0-0.2-0.1-0.4l-5.7-9.5c-0.2-0.2-0.4-0.4-0.7-0.4zm0 1.5 3.3 5.5h-0.8l-1.5-1.5-1 1.5-1-1.5-1.5 1.5h-0.9z");
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = haloColor;
    context.stroke(mountainPath);
    context.fillStyle = fillColor;
    context.fill(mountainPath);

    map.addImage(iconId, context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: 2 });
}
