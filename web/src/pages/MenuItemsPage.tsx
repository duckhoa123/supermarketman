import { useApp } from "../context";
import MenuItems from "./inventory/MenuItems";
import PrepListPanel from "./inventory/PrepList";

/** The dishes and drinks you sell: their recipes, plate costs and food cost %, and the prep items and prep list.
 * Staff see the prep list only (no recipes or costs). */
export default function MenuItemsPage() {
  const { location } = useApp();
  if (location.role === "staff") {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Menu</h1>
            <p>Prep list: lists sent to you to tick off, and new ones made from what's on hand and tomorrow's expected sales.</p>
          </div>
        </div>
        <PrepListPanel />
      </>
    );
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Menu</h1>
          <p>What you sell, with each dish's recipe, plate cost and food cost. Import your menu to set them up.</p>
        </div>
      </div>
      <MenuItems />
    </>
  );
}
