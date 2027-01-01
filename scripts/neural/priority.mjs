// ncnn makes its queues at Android's normal priority, the one the app's own screens are drawn at. A network that fills the card
// then keeps every screen of the phone waiting. This asks for the low one, where the driver has it.
import { readFileSync, writeFileSync } from "node:fs";

const MARK = "// grabberX: low priority";

const ASK = `${MARK}
#if __ANDROID_API__
    // VkDeviceQueueGlobalPriorityCreateInfoKHR, which ncnn's own Vulkan header leaves out.
    struct
    {
        VkStructureType sType;
        const void* pNext;
        int32_t globalPriority;
    } low_priority = {(VkStructureType)1000174000, 0, 128};
    const std::vector<const char*> normal_extensions = enabledExtensions;
    bool asks_low_priority = false;
    {
        uint32_t extension_count = 0;
        vkEnumerateDeviceExtensionProperties(info.physicalDevice(), 0, &extension_count, 0);
        std::vector<VkExtensionProperties> extensions(extension_count);
        vkEnumerateDeviceExtensionProperties(info.physicalDevice(), 0, &extension_count, extensions.data());
        const char* const names[2] = {"VK_KHR_global_priority", "VK_EXT_global_priority"};
        for (int k = 0; k < 2 && !asks_low_priority; k++)
        {
            for (uint32_t j = 0; j < extension_count && !asks_low_priority; j++)
            {
                if (strcmp(extensions[j].extensionName, names[k]) != 0) continue;
                enabledExtensions.push_back(names[k]);
                asks_low_priority = true;
            }
        }
    }
    if (asks_low_priority)
    {
        for (uint32_t k = 0; k < deviceCreateInfo.queueCreateInfoCount; k++) deviceQueueCreateInfos[k].pNext = &low_priority;
    }
#endif
`;

const AGAIN = `#if __ANDROID_API__
    if (ret != VK_SUCCESS && asks_low_priority)
    {
        for (uint32_t k = 0; k < deviceCreateInfo.queueCreateInfoCount; k++) deviceQueueCreateInfos[k].pNext = 0;
        deviceCreateInfo.enabledExtensionCount = normal_extensions.size();
        deviceCreateInfo.ppEnabledExtensionNames = normal_extensions.data();
        ret = vkCreateDevice(info.physicalDevice(), &deviceCreateInfo, 0, &d->device);
    }
#endif
`;

const BEFORE = "    deviceCreateInfo.pQueueCreateInfos = deviceQueueCreateInfos;\n";
const CREATE = "    VkResult ret = vkCreateDevice(info.physicalDevice(), &deviceCreateInfo, 0, &d->device);\n";

/** What a build of ncnn depends on besides its commit. */
export const PRIORITY = ASK + AGAIN;

/** Changes ncnn's `gpu.cpp`, once. */
export function lowerPriority(file) {
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  if (text.includes(MARK)) return;
  for (const place of [BEFORE, CREATE]) {
    if (text.split(place).length !== 2) throw new Error("ncnn makes its device in another way now: look at scripts/neural/priority.mjs");
  }
  writeFileSync(file, text.replace(BEFORE, () => ASK + BEFORE).replace(CREATE, () => CREATE + AGAIN));
}
